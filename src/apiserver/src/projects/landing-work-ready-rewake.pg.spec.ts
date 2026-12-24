/**
 * Re-waking `LANDING_WORK_READY` whenever staged work becomes uncovered again:
 *   1. Reopening a project via the project page (`ProjectsService.update`) re-delivers
 *      `LANDING_WORK_READY` for the same `(taskId, sha)` set under the reopen episode, dedupes on
 *      replay in that episode, and emits zero owner signals/cards.
 *   2. Reopening a project via a `PROJECT_REOPEN` owner request card
 *      (`OwnerRequestsService.reopenProject`) re-delivers `LANDING_WORK_READY` even when
 *      `tellCoordinatorProjectReopened` also queues a turn on the same edge, and emits zero owner
 *      signals/cards.
 *   3. Owner-cancelling a candidate (`LandingCandidateService.cancelCandidateForOwner`) re-delivers
 *      `LANDING_WORK_READY` for the now-uncovered staged set under the cancelled candidate's episode,
 *      dedupes on replay, and emits zero owner signals/cards.
 *   4. Superseding a candidate (`cancelOrSupersedeCandidate(..., targetState: 'SUPERSEDED')`) with
 *      no live replacement re-delivers `LANDING_WORK_READY`, while superseding via `submitCandidate`
 *      with a live replacement covering all staged tasks does NOT emit a spurious wake.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-work-ready-rewake.pg.spec.ts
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
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider, ProjectStatus as SharedProjectStatus } from '@orbit/shared';
import { Client } from 'pg';

import type { AuthCredential } from '../common/current-user.decorator';
import { hashPassword } from '../common/crypto.util';
import { OwnerRequestsService } from '../owner-requests/owner-requests.service';
import { OwnerSecretsService } from '../owner-requests/owner-secrets.service';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { readOwnerCards } from '../push/owner-cards';
import type { PushService } from '../push/push.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { WatchDeliveryService } from '../watches/watch-delivery.service';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { CompletionInputRouter } from './completion-input-router.service';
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
import { LandingWorkReadyProducer } from './landing-work-ready.producer';
import { readOwnerDecisionSignals } from './owner-decision-signal';
import { PolicyGateService } from './policy-gate.service';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { taskHoldingRef } from './project-integration-job';
import { ProjectOpenItemService } from './project-open-item.service';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const SHA = (ch: string) => ch.repeat(40);
const LOGIN = { kind: 'LOGIN' } as unknown as AuthCredential;

test('LANDING_WORK_READY re-wakes on both reopen paths and on candidate cancel/supersede with no replacement', {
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

  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const push = {
    notifyOwnerRequest: async () => undefined,
    scheduleBadgeSync: () => undefined,
  } as unknown as PushService;
  const sessions = new SessionsService(db, queue, realtime);
  const wakes = new CoordinatorWakeService(db);
  const convergence = new CoordinatorConvergenceService(db);
  const deliveries = new CoordinatorDeliveryService(db, wakes, sessions);
  const landingWorkReady = new LandingWorkReadyProducer(db, convergence, deliveries);
  const noop = { afterCommit: async () => [], factsFor: async () => [] } as never;
  const router = new CompletionInputRouter(
    wakes,
    noop,
    noop,
    noop,
    { resolveLandedBlockers: async () => undefined } as never,
    noop,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    landingWorkReady,
  );
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const openItems = new ProjectOpenItemService(db, sessions);
  const projects = new ProjectsService(
    db,
    acceptance,
    sessions,
    realtime,
    openItems,
    convergence,
    undefined,
    push,
    router,
  );
  const watchDelivery = new WatchDeliveryService(db, sessions, push, {
    retryBaseMs: 0,
    retryMaxMs: 0,
    pollIntervalMs: 3_600_000,
  });
  const secrets = new OwnerSecretsService(db);
  const ownerRequests = new OwnerRequestsService(
    db,
    secrets,
    push,
    watchDelivery,
    realtime,
    undefined,
    sessions,
    undefined,
    null,
    router,
  );
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems);
  const declinedProducer = new LandingCandidateCoordinatorProducer(db, convergence, deliveries);
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    sessions,
    openItems,
    realtime,
    undefined,
    push,
    undefined,
    undefined,
    declinedProducer,
    router,
  );

  let episodeCounter = 1;

  async function makeWorld(label: string) {
    const ownerId = randomUUID();
    await prisma.user.create({
      data: {
        id: ownerId,
        email: `lwr-${label}-${RUN}@test.invalid`,
        name: `LWR ${label}`,
        passwordHash: hashPassword('pw'),
      },
    });
    const runnerId = randomUUID();
    await prisma.runner.create({
      data: {
        id: runnerId,
        ownerId,
        name: `lwr-runner-${label}-${RUN}`,
        tokenHash: SHA('9').slice(0, 64),
        status: RunnerStatus.ONLINE,
        capabilities: ['integration-job/v1', 'integration-progress/v2'],
        capabilitiesReportedAt: new Date(),
        lastHeartbeatAt: new Date(),
      },
    });
    const repoUrl = `https://github.com/acme/lwr-${label}-${RUN}`;
    const workspaceId = randomUUID();
    await prisma.workspace.create({
      data: {
        id: workspaceId,
        ownerId,
        runnerId,
        name: `lwr-ws-${label}-${RUN}`,
        workDir: `/tmp/lwr-${label}-${RUN}`,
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
        title: `Coordinator ${label}`,
        prompt: `Coordinate ${label}`,
        provider: AgentProvider.CLAUDE,
        engine: AgentProvider.CLAUDE,
        model: 'claude-opus-5-5',
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        openedBy: 'COORDINATOR',
        numTurns: 1,
        startedAt: new Date(),
        runtimeSessionId: `runtime-${coordinatorSessionId}`,
      },
    });
    await prisma.conversationTurn.create({
      data: {
        sessionId: coordinatorSessionId,
        seq: 1,
        clientTurnId: SessionsService.initialTurnClientId(coordinatorSessionId),
        kind: 'message',
        content: `Coordinate ${label}`,
        status: 'ANSWERED',
      },
    });

    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId,
        ownerId,
        title: `LWR ${label}`,
        status: ProjectStatus.OPEN,
        startedAt: new Date(),
        coordinatorSessionId,
        coordinatorWorkspaceId: workspaceId,
      },
    });
    await prisma.projectRuntime.upsert({ where: { projectId }, create: { projectId }, update: {} });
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
    await prisma.projectLandingPolicy.create({
      data: {
        projectId,
        ownerId,
        policyText: 'Verify all staged tasks before landing to main.',
        authority: 'ASK_OWNER',
        policyRevision: 1,
        confirmedAt: new Date(),
        confirmedByUserId: ownerId,
        hardGuardrails: [],
      },
    });

    const taskId = randomUUID();
    const taskSha = SHA('1');
    await prisma.task.create({
      data: {
        id: taskId,
        ownerId,
        creatorType: CreatorType.USER,
        creatorId: ownerId,
        projectId,
        title: `${label} staged task`,
        acceptanceCriteria: 'Passes',
        completionCriterion: TaskCompletionCriterion.EXECUTABLE,
        acceptanceCommand: 'true',
        acceptanceExpectedExitCode: 0,
        status: 'DONE',
        deliveredSha: taskSha,
        deliveredBaseSha: SHA('a'),
        deliveredBranch: `orbit/task-${label}`,
      },
    });
    await prisma.projectIntegrationJob.create({
      data: {
        projectId,
        ownerId,
        codebaseId,
        taskId,
        kind: 'STAGE_TASK',
        generation: 1,
        serialKey: `stage:${taskId}`,
        targetRef: taskHoldingRef(taskId),
        upstreamRef: 'refs/heads/main',
        sourceRef: `refs/heads/orbit/task-${label}`,
        sourceSha: taskSha,
        landedSha: taskSha,
        testedTreeSha: SHA('5'),
        landedTreeSha: SHA('5'),
        state: 'LANDED',
        idempotencyKey: `ij:v1:STAGE_TASK:${taskId}:1`,
      },
    });

    return {
      ownerId,
      runnerId,
      workspaceId,
      projectId,
      codebaseId,
      coordinatorSessionId,
      taskId,
      taskSha,
      serialKey: `${repoUrl}#refs/heads/main`,
    };
  }

  type World = Awaited<ReturnType<typeof makeWorld>>;

  async function seedActiveCandidate(w: World, state = 'VERIFYING') {
    const candidateId = randomUUID();
    const landingId = randomUUID();
    await prisma.projectLanding.create({
      data: {
        id: landingId,
        ownerId: w.ownerId,
        projectId: w.projectId,
        codebaseId: w.codebaseId,
        subject: 'CANDIDATE',
        episode: episodeCounter++,
        sessionId: randomUUID(),
      },
    });
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId,
        projectId: w.projectId,
        codebaseId: w.codebaseId,
        ownerId: w.ownerId,
        landingId,
        serialKey: w.serialKey,
        policyRevision: 1,
        upstreamRef: 'refs/heads/main',
        sourceTaskIds: [w.taskId],
        sourceCommits: [{ taskId: w.taskId, sha: w.taskSha, ref: taskHoldingRef(w.taskId) }],
        baseSha: SHA('a'),
        candidateCommitSha: SHA('c'),
        candidateTreeSha: SHA('d'),
        candidateRef: `refs/heads/orbit/candidate/${candidateId}`,
        state,
      },
    });
    return { candidateId, landingId };
  }

  const wakesOf = (projectId: string) => prisma.projectCoordinatorWake.findMany({
    where: { projectId, event: 'LANDING_WORK_READY' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });

  async function assertNothingReachedOwner(ownerId: string, projectId: string) {
    assert.deepEqual(
      await readOwnerDecisionSignals(prisma, ownerId),
      [],
      're-waking LANDING_WORK_READY must produce no owner decision signal',
    );
    assert.deepEqual(
      await readOwnerCards(prisma, ownerId),
      [],
      're-waking LANDING_WORK_READY must produce no owner card',
    );
    assert.equal(
      await prisma.projectOpenItem.count({ where: { projectId, assignee: 'OWNER', state: 'OPEN' } }),
      0,
      're-waking LANDING_WORK_READY must open no owner open item',
    );
  }

  await t.test('1. reopening via ProjectsService.update re-delivers LANDING_WORK_READY for uncovered staged work', async () => {
    const w = await makeWorld('reopen-page');
    // Initial wake while project is OPEN.
    const first = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(first[0]?.outcome, 'DELIVERED');
    assert.equal((await wakesOf(w.projectId)).length, 1);

    // Owner records the project DONE (e.g. prematurely while staged work sits unlanded).
    await prisma.project.update({
      where: { id: w.projectId },
      data: { status: ProjectStatus.DONE, doneBy: 'OWNER', doneAt: new Date(Date.now() - 10_000) },
    });
    assert.equal(await landingWorkReady.factFor(w.projectId), null, 'DONE project emits no LANDING_WORK_READY');

    // Owner presses Reopen on the project page (`ProjectsService.update`).
    await projects.update(w.ownerId, w.projectId, { status: SharedProjectStatus.OPEN }, undefined, LOGIN);

    const wakesAfterReopen = await wakesOf(w.projectId);
    assert.equal(wakesAfterReopen.length, 2, 'reopening via project page must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterReopen[1]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterReopen[1]!.subjectVersion, wakesAfterReopen[0]!.subjectVersion);

    // Replaying within the same reopen episode dedupes cleanly.
    const replay = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(replay[0]?.outcome, 'ALREADY_AWAKE');
    assert.equal((await wakesOf(w.projectId)).length, 2);

    await assertNothingReachedOwner(w.ownerId, w.projectId);
  });

  await t.test('2. reopening via OwnerRequestsService.reopenProject re-delivers LANDING_WORK_READY', async () => {
    const w = await makeWorld('reopen-card');
    // Initial wake while project is OPEN.
    const first = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(first[0]?.outcome, 'DELIVERED');
    assert.equal((await wakesOf(w.projectId)).length, 1);

    // Another session files a PROJECT_REOPEN card on the settled project, so answering it ALSO calls
    // `tellCoordinatorProjectReopened` right before `routeLandingWorkReady`.
    const askerSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: askerSessionId,
        ownerId: w.ownerId,
        creatorId: w.ownerId,
        workspaceId: w.workspaceId,
        assignedRunnerId: w.runnerId,
        title: 'Asker session',
        prompt: 'Ask to reopen',
        provider: AgentProvider.CLAUDE,
        turnState: null,
        dispatchOrigin: SessionDispatchOrigin.USER,
        numTurns: 1,
        startedAt: new Date(),
        runtimeSessionId: `runtime-${askerSessionId}`,
      },
    });
    await prisma.project.update({
      where: { id: w.projectId },
      data: { status: ProjectStatus.DONE, doneBy: 'OWNER', doneAt: new Date(Date.now() - 10_000) },
    });
    const filed = await ownerRequests.fileProjectReopen(
      w.ownerId,
      { runnerId: w.runnerId, sessionHeader: askerSessionId },
      w.projectId,
      { why: 'Staged commits still need to land on main.', plannedWork: 'Submit landing candidate.' },
    );

    // Owner presses Reopen on the card (`OwnerRequestsService.reopenProject`).
    await ownerRequests.reopenProject(w.ownerId, filed.id, null, null);

    const wakesAfterReopen = await wakesOf(w.projectId);
    assert.equal(wakesAfterReopen.length, 2, 'reopening via PROJECT_REOPEN card must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterReopen[1]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterReopen[1]!.subjectVersion, wakesAfterReopen[0]!.subjectVersion);

    // Replaying within the same reopen episode dedupes cleanly.
    const replay = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(replay[0]?.outcome, 'ALREADY_AWAKE');
    assert.equal((await wakesOf(w.projectId)).length, 2);

    await assertNothingReachedOwner(w.ownerId, w.projectId);
  });

  await t.test('3. owner-cancelling a candidate with no replacement re-delivers LANDING_WORK_READY', async () => {
    const w = await makeWorld('owner-cancel');
    const first = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(first[0]?.outcome, 'DELIVERED');
    assert.equal((await wakesOf(w.projectId)).length, 1);

    const c = await seedActiveCandidate(w, 'VERIFYING');
    assert.equal(await landingWorkReady.factFor(w.projectId), null, 'live candidate covers staged work');

    const cancelled = await candidates.cancelCandidateForOwner({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c.candidateId,
      actingSessionId: undefined,
      reason: 'Stop this candidate and resubmit cleanly',
    });
    assert.equal(cancelled.state, 'CANCELLED');

    const wakesAfterCancel = await wakesOf(w.projectId);
    assert.equal(wakesAfterCancel.length, 2, 'owner cancel must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterCancel[1]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterCancel[1]!.subjectVersion, wakesAfterCancel[0]!.subjectVersion);
    assert.equal(
      (wakesAfterCancel[1]!.detail as { latestUncoveringCandidateId?: string }).latestUncoveringCandidateId,
      c.candidateId,
    );

    // Replaying in the same post-cancel episode dedupes cleanly.
    const replay = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(replay[0]?.outcome, 'ALREADY_AWAKE');
    assert.equal((await wakesOf(w.projectId)).length, 2);

    await assertNothingReachedOwner(w.ownerId, w.projectId);
  });

  await t.test('4. superseding with no replacement re-delivers LANDING_WORK_READY; replacing via submitCandidate does not', async () => {
    const w = await makeWorld('supersede');
    const first = await router.routeLandingWorkReady([w.projectId]);
    assert.equal(first[0]?.outcome, 'DELIVERED');
    assert.equal((await wakesOf(w.projectId)).length, 1);

    const c1 = await seedActiveCandidate(w, 'VERIFYING');
    // Replacing c1 with a new candidate covering the same staged task via submitCandidate must NOT
    // emit a spurious LANDING_WORK_READY wake mid-replacement.
    const replaced = await candidates.submitCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      caller: { kind: 'COORDINATOR', sessionId: w.coordinatorSessionId },
      taskIds: [w.taskId],
    });
    assert.equal(replaced.state, 'PREPARING');
    assert.equal((await wakesOf(w.projectId)).length, 1, 'superseding with a live replacement must not re-wake');
    assert.equal(
      (await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1.candidateId } })).state,
      'SUPERSEDED',
    );

    // Superseding the replacement candidate with NO live replacement DOES re-deliver LANDING_WORK_READY.
    const superseded = await candidates.cancelOrSupersedeCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: replaced.candidateId,
      targetState: 'SUPERSEDED',
      reason: 'Superseded with no replacement',
    });
    assert.equal(superseded.state, 'SUPERSEDED');

    const wakesAfterSupersede = await wakesOf(w.projectId);
    assert.equal(wakesAfterSupersede.length, 2, 'superseding with no replacement must re-deliver LANDING_WORK_READY');
    assert.equal(wakesAfterSupersede[1]!.status, 'DELIVERED');
    assert.notEqual(wakesAfterSupersede[1]!.subjectVersion, wakesAfterSupersede[0]!.subjectVersion);
    assert.equal(
      (wakesAfterSupersede[1]!.detail as { latestUncoveringCandidateId?: string }).latestUncoveringCandidateId,
      replaced.candidateId,
    );

    await assertNothingReachedOwner(w.ownerId, w.projectId);
  });
});
