/**
 * Agent-First Landing P2c — W7 Author-Session Failure Re-Entry with `VERIFIER` Evidence (§8.1):
 *   1. Single-task `AGENT_CHECK` (`LANDING_VERIFIER`) failure resumes the author's `task_done`
 *      session under `landing-fix:v1:<candidateId>` with copied/readable `VERIFIER`
 *      `evidenceFileIds` (annotated screenshots + verifier findings), leaving original verifier
 *      attachments untouched & immutable, and proving G6 idempotent replay byte-for-byte.
 *   2. Author commits a fix and `/finalize` settles `delivered_sha` -> automatically runs
 *      check-free `STAGE_TASK` -> on `STAGE_TASK` `LANDED`, automatically creates the next
 *      `ProjectLandingCandidate` generation (`PREPARING` + `PREPARE_CANDIDATE`) and closes the
 *      prior failure item cleanly with zero Coordinator noise.
 *   3. Single-task `SHELL` failure delivers failing log tail (Round 2), and Round 3 hits max 2
 *      rounds (`ROUNDS_EXHAUSTED`) — handing back to Coordinator with full step receipts without
 *      reviving the author session a 3rd time.
 *   4. Single-task `CONFLICT` resumes author session with conflicting files, and ending without a
 *      new commit hands back (`NO_NEW_COMMIT`) to Coordinator.
 *   5. Multi-task batch `CONFLICT`, baseline failure (`baselineFailure: true`),
 *      `GATE_SESSION_FAILED`, and `TARGET_MOVED_EXHAUSTED` route directly to the Coordinator as
 *      open items with full frozen step receipts (never reviving author sessions).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-fix-verifier-reentry.pg.spec.ts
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
import {
  AgentProvider,
  RunStatus as SharedRunStatus,
  uuidToBase62,
} from '@orbit/shared';
import { Client } from 'pg';

import { FilesService } from '../files/files.service';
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
import { RunnerApiController } from '../runner-api/runner-api.controller';
import { deterministicTurnAttachmentCopyId } from '../sessions/landing-fix-turn-key';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { LandingCandidateService } from './landing-candidate.service';
import { landingFixTurnId } from './landing-fix-turn';
import { LandingVerifierService } from './landing-verifier.service';
import { PolicyGateService } from './policy-gate.service';
import { canonicalRepoUrl } from './project-integration-line';
import { ProjectOpenItemService } from './project-open-item.service';
import '../test-support/dequeue-under-lease';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const RUN = randomUUID().slice(0, 8);
const sha = (ch: string) => ch.repeat(40);
const hashToken = (raw: string) => createHash('sha256').update(raw).digest('hex');

const CAPABILITIES = ['integration-job/v1', 'integration-progress/v2', 'integration-observe/v1'];

function makeStack(prisma: PrismaClient) {
  const db = prisma as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const push = new Proxy({}, { get: () => () => Promise.resolve() }) as unknown as PushService;
  const sessions = new SessionsService(db, queue, realtime);
  const files = new FilesService(db);
  const openItems = new ProjectOpenItemService(db, sessions, push);
  const tasks = new TasksService(db, sessions, realtime, undefined, undefined, undefined, openItems);
  const verifiers = new LandingVerifierService(db, sessions);
  const policyGate = new PolicyGateService(db, verifiers, sessions, openItems, realtime, push);
  const candidates = new LandingCandidateService(
    db,
    policyGate,
    verifiers,
    sessions,
    openItems,
    realtime,
    undefined,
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
  const api = new RunnerApiController(
    db,
    queue,
    realtime,
    push,
    {} as never,
    { expand: async (_ownerId: string, content?: string) => content } as never,
    { appendFor: async (_tx: unknown, _sessionId: string, content?: string) => content } as never,
    undefined,
    undefined,
    tasks,
    undefined,
    sessions,
    openItems,
  );
  return { db, sessions, files, openItems, tasks, verifiers, policyGate, candidates, api };
}

async function seedWorld(prisma: PrismaClient, label: string) {
  const ownerId = randomUUID();
  const runnerId = randomUUID();
  const workspaceId = randomUUID();
  const projectId = randomUUID();
  const coordinatorSessionId = randomUUID();
  const repoUrl = `https://github.com/acme/w7-${label}-${RUN}-${projectId.slice(0, 6)}.git`;

  await prisma.user.create({
    data: { id: ownerId, email: `w7-${label}-${ownerId}@test.invalid`, name: `W7 ${label}`, passwordHash: 'x' },
  });
  await prisma.runner.create({
    data: {
      id: runnerId,
      ownerId,
      name: `w7-runner-${label}-${RUN}`,
      tokenHash: hashToken(`tok-${runnerId}`),
      status: RunnerStatus.ONLINE,
      capabilities: CAPABILITIES,
      capabilitiesReportedAt: new Date(),
      lastHeartbeatAt: new Date(),
      maxConcurrent: 8,
      heartbeatLeaseOwner: randomUUID(),
    },
  });
  await prisma.workspace.create({
    data: {
      id: workspaceId,
      ownerId,
      runnerId,
      name: `w7-ws-${label}-${RUN}`,
      enabled: true,
      workDir: `/tmp/w7-${label}-${RUN}`,
      repoUrl,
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
      title: `Coordinator ${label}`,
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
      title: `W7 Re-Entry ${label}`,
      goal: 'Verify W7 author re-entry and Coordinator routing',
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
      integrationRef: `refs/heads/project/w7-${projectId.slice(0, 8)}`,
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
      authority: 'AUTOMATIC',
      policyText: 'Run tests and browser visual checks before landing to main.',
      hardGuardrails: [],
      policyRevision: 1,
      confirmedAt: new Date(),
      confirmedByUserId: ownerId,
    },
  });
  return { ownerId, runnerId, workspaceId, projectId, coordinatorSessionId, codebaseId: codebase.id };
}

/**
 * Create a DONE code task whose author work session ended via `task_done` with `cancel_requested_at`
 * set (matching real production `claimParkedSessionEnd`, wiki pitfall `3590hpohGRv3OKyVtYY4W`).
 */
async function createTaskDoneAuthorSession(
  prisma: PrismaClient,
  w: { ownerId: string; runnerId: string; workspaceId: string; projectId: string },
  input: { title: string; branch: string; baseSha: string; deliveredSha: string },
) {
  const taskId = randomUUID();
  const sessionId = randomUUID();
  const now = new Date(Date.now() - 60_000);

  await prisma.task.create({
    data: {
      id: taskId,
      ownerId: w.ownerId,
      projectId: w.projectId,
      creatorType: 'USER',
      creatorId: w.ownerId,
      assigneeId: w.workspaceId,
      title: input.title,
      status: TaskStatus.DONE,
      completionCriterion: TaskCompletionCriterion.OWNER_CONFIRMED,
      deliveredSha: input.deliveredSha,
      deliveredBaseSha: input.baseSha,
      deliveredBranch: input.branch,
      deliveredSessionId: sessionId,
      deliveredAt: now,
    },
  });
  await prisma.session.create({
    data: {
      id: sessionId,
      ownerId: w.ownerId,
      creatorId: w.ownerId,
      taskId,
      workspaceId: w.workspaceId,
      assignedRunnerId: w.runnerId,
      title: `Work: ${input.title}`,
      prompt: `Implement ${input.title}`,
      provider: AgentProvider.CLAUDE,
      engine: AgentProvider.CLAUDE,
      model: 'claude-sonnet-4-5',
      turnState: null,
      dispatchOrigin: SessionDispatchOrigin.USER,
      startsTaskWork: true,
      isolationStatus: 'worktree',
      branch: input.branch,
      branchSha: input.deliveredSha,
      baseSha: input.baseSha,
      numTurns: 1,
      startedAt: now,
      cancelRequestedAt: now,
      finishedAt: now,
      endReason: 'task_done',
      runtimeSessionId: `rt-${sessionId}`,
      changedFiles: [{ path: 'src/web/src/Settings.tsx', status: 'M', additions: 10, deletions: 2 }] as Prisma.InputJsonValue,
    },
  });
  await prisma.conversationTurn.create({
    data: {
      sessionId,
      seq: 1,
      clientTurnId: SessionsService.initialTurnClientId(sessionId),
      kind: 'message',
      content: `Implement ${input.title}`,
      status: 'ANSWERED',
    },
  });
  return { taskId, sessionId };
}

/** Drive a revived author session through fix turn completion, task_done end request, and runner /finalize. */
async function completeAuthorFixAndFinalize(
  prisma: PrismaClient,
  api: RunnerApiController,
  w: { runnerId: string },
  input: {
    sessionId: string;
    branch: string;
    baseSha: string;
    newBranchSha: string;
    lastAssistantText: string;
  },
) {
  const turn = await prisma.conversationTurn.findFirstOrThrow({
    where: { sessionId: input.sessionId, status: 'PENDING' },
    orderBy: { seq: 'desc' },
  });
  const now = new Date();
  const leaseOwner = randomUUID();
  const generation = randomUUID();
  await prisma.conversationTurn.update({
    where: { id: turn.id },
    data: { status: 'ANSWERED', outcome: 'ANSWERED', deliveredAt: now, answeredAt: now },
  });
  // Simulate runner holding the session lease and task_done idle end request before /finalize.
  await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
    await tx.session.update({
      where: { id: input.sessionId },
      data: {
        turnState: null,
        inboxLeaseOwner: leaseOwner,
        inboxLeaseGeneration: generation,
        cancelRequestedAt: now,
        endReason: 'task_done',
        lastAssistantText: input.lastAssistantText,
      },
    });
    await tx.inboxLeaseGeneration.updateMany({
      where: { sessionId: input.sessionId, retiredAt: null },
      data: { retiredAt: now },
    });
    await tx.inboxLeaseGeneration.create({
      data: { generation, sessionId: input.sessionId, leaseOwner },
    });
  });
  await api.finalize({ id: w.runnerId } as never, input.sessionId, {
    status: SharedRunStatus.SUCCEEDED,
    isolationStatus: 'worktree',
    branch: input.branch,
    branchSha: input.newBranchSha,
    baseSha: input.baseSha,
    leaseOwner,
  } as never);
}

test('Agent-First Landing P2c: W7 verifier evidence re-entry, max 2 rounds, and Coordinator routing', {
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
  const logger = new Logger('P2cW7ReentrySpec');

  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const stack = makeStack(prisma);

  await t.test('1. VERIFIER AGENT_CHECK failure -> copied readable evidenceFileIds (G6 replay immutable) -> /finalize -> STAGE_TASK -> next candidate -> Round 2 SHELL tail -> Round 3 ROUNDS_EXHAUSTED', async () => {
    const w = await seedWorld(prisma, 'verifier-loop');
    const BASE = sha('1');
    const ORIG_SHA = sha('a');
    const FIX1_SHA = sha('b');
    const FIX2_SHA = sha('c');
    const BRANCH = `orbit/w7-settings-${RUN}`;

    const author = await createTaskDoneAuthorSession(prisma, w, {
      title: 'Fix Settings layout',
      branch: BRANCH,
      baseSha: BASE,
      deliveredSha: ORIG_SHA,
    });

    // ── Round 1: Candidate C1 fails on AGENT_CHECK (BROWSER_VISUAL) with annotated screenshot Attachment.
    const c1 = await stack.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [author.taskId],
      sourceCommits: [{ taskId: author.taskId, sha: ORIG_SHA, ref: `refs/heads/orbit/task/${author.taskId}` }],
    });
    const prep1 = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c1.candidateId,
      outcome: 'READY',
      baseSha: BASE,
      candidateCommitSha: sha('2'),
      candidateTreeSha: sha('3'),
    });
    const plan1 = await stack.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.candidateId,
      actingSessionId: prep1.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Verify Settings page visually.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{
            kind: 'AGENT_CHECK',
            id: 'visual-settings',
            name: 'Browser visual check · Settings',
            mode: 'BROWSER_VISUAL',
            instructions: 'Check Settings card alignment at 1280px',
            expectedEvidence: 'Annotated screenshot of Settings card',
            why: 'UI change',
          }],
        }],
      },
    });
    assert.equal(plan1.verifierSessionsPlanned.length, 1);
    const { stepId: verifierStepId, sessionId: verifierSessionId } = plan1.verifierSessionsPlanned[0]!;

    // Upload a real PNG screenshot Attachment in the LANDING_VERIFIER session.
    const pngBytes = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    const verifierScreenshot = await prisma.attachment.create({
      data: {
        ownerId: w.ownerId,
        sessionId: verifierSessionId,
        mimeType: 'image/png',
        sizeBytes: pngBytes.length,
        fileName: 'settings-overflow-annotated.png',
        label: 'Annotated screenshot: Save button clipped on Settings card',
        data: pngBytes,
      },
    });

    // Verifier reports FAIL with findings and evidenceFileIds.
    await stack.candidates.reportVerifierStepResult({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.candidateId,
      stepId: verifierStepId,
      actingSessionId: verifierSessionId,
      rawReport: {
        result: 'FAIL',
        summary: 'Save button overflows right edge by 24px on Settings card.',
        evidenceFileIds: [verifierScreenshot.id],
      },
    });

    const c1Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c1.candidateId } });
    assert.equal(c1Judging.state, 'JUDGING');

    // Policy Gate signs FAIL -> automatically hands off to author's task_done session!
    const v1 = await stack.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c1.candidateId,
      actingSessionId: c1Judging.policySessionId!,
      rawVerdict: {
        verdict: 'FAIL',
        summary: 'Browser visual verifier found Save button overflow.',
      },
    });
    assert.equal(v1.candidateState, 'FAILED');
    assert.equal(v1.routedTo, 'AUTHOR_SESSION');
    assert.equal(v1.workSessionId, author.sessionId);
    assert.ok(v1.openItemId);

    // Author session must be revived under landing-fix:v1:<candidateId> with copied readable screenshot!
    const authorAfterRevive = await prisma.session.findUniqueOrThrow({ where: { id: author.sessionId } });
    assert.equal(authorAfterRevive.finishedAt, null, 'task_done author session must be revived');
    assert.equal(authorAfterRevive.turnState, 'QUEUED');

    const expectedTurnKey = landingFixTurnId(c1.candidateId);
    const fixTurn1 = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: author.sessionId, clientTurnId: expectedTurnKey } },
      include: { attachments: true },
    });
    assert.match(fixTurn1.content ?? '', /Save button overflows right edge by 24px/);
    assert.match(fixTurn1.content ?? '', /settings-overflow-annotated\.png/);
    assert.equal(fixTurn1.attachments.length, 1, 'copied verifier screenshot must be attached to the fix turn');

    const expectedCopyId = deterministicTurnAttachmentCopyId(author.sessionId, expectedTurnKey, verifierScreenshot.id);
    assert.equal(fixTurn1.attachments[0]!.id, expectedCopyId);
    assert.equal(fixTurn1.attachments[0]!.sessionId, author.sessionId);
    assert.equal(fixTurn1.attachments[0]!.fileName, 'settings-overflow-annotated.png');
    assert.equal(fixTurn1.attachments[0]!.label, 'Annotated screenshot: Save button clipped on Settings card');
    assert.match(fixTurn1.content ?? '', new RegExp(uuidToBase62(expectedCopyId)));

    // Author session can read the copied screenshot via FilesService.readableInSession; original stays immutable in verifier session!
    const readableWhere = await stack.files.readableInSession(
      { id: author.sessionId, ownerId: w.ownerId, taskId: author.taskId },
      expectedCopyId,
    );
    const described = await stack.files.describeFile(readableWhere);
    assert.ok(described, 'copied verifier evidence must be readable in the author session');
    assert.equal(described.name, 'settings-overflow-annotated.png');

    const originalStillUntouched = await prisma.attachment.findUniqueOrThrow({ where: { id: verifierScreenshot.id } });
    assert.equal(originalStillUntouched.sessionId, verifierSessionId);
    assert.equal(originalStillUntouched.turnId, null);

    // G6 replay: re-sending exact same landing-fix:v1:<candidateId> + attachmentIds is idempotent with zero duplicates!
    const replayed = await stack.sessions.resume(w.ownerId, author.sessionId, {
      clientTurnId: expectedTurnKey,
      content: fixTurn1.content ?? '',
      intent: 'NEXT_TURN',
      attachmentIds: [verifierScreenshot.id],
    });
    assert.equal(replayed.turnId, fixTurn1.id);
    assert.equal(
      await prisma.attachment.count({ where: { sessionId: author.sessionId, turnId: fixTurn1.id } }),
      1,
      'G6 replay must not duplicate copied attachments',
    );

    // Task delivered_sha was cleared by acceptLandingFix while task stayed DONE (R2).
    const taskDuringFix = await prisma.task.findUniqueOrThrow({ where: { id: author.taskId } });
    assert.equal(taskDuringFix.status, TaskStatus.DONE);
    assert.equal(taskDuringFix.deliveredSha, null);

    // Coordinator must NOT have received any turn for this single-task failure!
    assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), 1);

    // ── Author commits FIX1_SHA and /finalize settles delivered_sha -> queues STAGE_TASK!
    await completeAuthorFixAndFinalize(prisma, stack.api, w, {
      sessionId: author.sessionId,
      branch: BRANCH,
      baseSha: BASE,
      newBranchSha: FIX1_SHA,
      lastAssistantText: 'Fixed Save button flex container width.',
    });

    const taskAfterFix1 = await prisma.task.findUniqueOrThrow({ where: { id: author.taskId } });
    assert.equal(taskAfterFix1.deliveredSha, FIX1_SHA);

    const stageJob1 = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { taskId: author.taskId, kind: 'STAGE_TASK', retryRequestedBySessionId: author.sessionId },
      orderBy: { createdAt: 'desc' },
    });
    assert.equal(stageJob1.state, 'QUEUED');
    assert.equal(stageJob1.retryFailureClass, 'CHECK_FAILED');

    const item1Handling = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: v1.openItemId! } });
    assert.equal(item1Handling.handlingJobId, stageJob1.id);

    // Runner claims & lands STAGE_TASK -> atomically creates next ProjectLandingCandidate generation C2!
    let stageCmd1: Awaited<ReturnType<typeof dispatchIntegrationJobs>>[number] | undefined;
    for (let beat = 0; beat < 10 && !stageCmd1; beat += 1) {
      const batch = await dispatchIntegrationJobs(stack.db, {
        runnerId: w.runnerId,
        leaseOwner: randomUUID(),
        draining: false,
        capabilities: CAPABILITIES,
      });
      stageCmd1 = batch.find((c) => c.jobId === stageJob1.id);
      if (batch.length === 0) break;
    }
    assert.ok(stageCmd1, 'W7 STAGE_TASK must be claimed by runner');

    const stageRes1 = await applyIntegrationJobResult(stack.db, {
      jobId: stageCmd1.jobId,
      ownerId: w.ownerId,
      runnerId: w.runnerId,
      body: {
        claimGeneration: stageCmd1.claimGeneration,
        leaseOwner: stageCmd1.leaseOwner,
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: FIX1_SHA,
        testedSha: FIX1_SHA,
        testedTreeSha: sha('e'),
        landedSha: FIX1_SHA,
        landedTreeSha: sha('e'),
        upstreamSha: BASE,
        targetShaBefore: BASE,
      } as never,
    });
    await deliverIntegrationAftermath({
      prisma: stack.db,
      logger,
      openItems: stack.openItems,
      landingCandidates: stack.candidates,
    }, stageRes1.after, stageRes1.answer.openItemId);

    // Prior open item is RESOLVED / HANDLED, Coordinator got 0 turns, and C2 exists in PREPARING with FIX1_SHA!
    const item1Closed = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: v1.openItemId! } });
    assert.equal(item1Closed.state, 'RESOLVED');
    assert.equal(item1Closed.resolution, 'HANDLED');
    assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), 1);

    assert.ok(stageRes1.after?.w7ReentryCandidateId, 'W7 STAGE_TASK landing must automatically create next candidate generation');
    const c2 = await prisma.projectLandingCandidate.findUniqueOrThrow({
      where: { id: stageRes1.after!.w7ReentryCandidateId! },
    });
    assert.equal(c2.state, 'PREPARING');
    assert.deepEqual(c2.sourceTaskIds, [author.taskId]);
    const c2Commits = c2.sourceCommits as Array<{ taskId?: string; sha: string; ref?: string }>;
    assert.equal(c2Commits[0]?.sha, FIX1_SHA);
    const c2PrepJob = await prisma.projectIntegrationJob.findFirst({
      where: { landingId: c2.landingId, kind: 'PREPARE_CANDIDATE', state: 'QUEUED' },
    });
    assert.ok(c2PrepJob, 'next candidate generation must have a queued PREPARE_CANDIDATE job');

    // ── Round 2: C2 fails on SHELL step (with failing log tail) -> resumes author session a 2nd time!
    const prep2 = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c2.id,
      outcome: 'READY',
      baseSha: BASE,
      candidateCommitSha: sha('4'),
      candidateTreeSha: sha('5'),
    });
    const plan2 = await stack.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c2.id,
      actingSessionId: prep2.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Run web unit tests after layout fix.',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{
            kind: 'SHELL',
            id: 'web-test',
            name: 'Web unit tests',
            command: 'npm test',
            why: 'Verify web tests',
          }],
        }],
      },
    });
    const shellJobId = plan2.shellJobsQueued[0]!;
    await prisma.projectIntegrationJobLog.create({
      data: {
        jobId: shellJobId,
        claimGeneration: 1n,
        round: 1,
        seq: 1,
        checkName: 'LANDING_CHECK',
        checkIndex: 1,
        text: 'FAIL src/Settings.spec.ts\nAssertionError: expected button width <= 120px, got 144px\n',
      },
    });
    await stack.candidates.onShellStepCompleted({
      ownerId: w.ownerId,
      integrationJobId: shellJobId,
      jobState: 'CHECK_FAILED',
      exitCode: 1,
      summary: '1 test failed in Settings.spec.ts',
    });

    const c2Judging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: c2.id } });
    const v2 = await stack.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: c2.id,
      actingSessionId: c2Judging.policySessionId!,
      rawVerdict: { verdict: 'FAIL', summary: 'Settings.spec.ts failed.' },
    });
    assert.equal(v2.routedTo, 'AUTHOR_SESSION');
    const fixTurn2 = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: author.sessionId, clientTurnId: landingFixTurnId(c2.id) } },
    });
    assert.match(fixTurn2.content ?? '', /AssertionError: expected button width <= 120px, got 144px/);

    // Author commits FIX2_SHA -> /finalize -> 2nd STAGE_TASK -> creates C3!
    await completeAuthorFixAndFinalize(prisma, stack.api, w, {
      sessionId: author.sessionId,
      branch: BRANCH,
      baseSha: BASE,
      newBranchSha: FIX2_SHA,
      lastAssistantText: 'Updated Settings button width to 112px.',
    });
    const stageJob2 = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { taskId: author.taskId, kind: 'STAGE_TASK', state: 'QUEUED' },
    });
    let stageCmd2: Awaited<ReturnType<typeof dispatchIntegrationJobs>>[number] | undefined;
    for (let beat = 0; beat < 10 && !stageCmd2; beat += 1) {
      const batch = await dispatchIntegrationJobs(stack.db, {
        runnerId: w.runnerId,
        leaseOwner: randomUUID(),
        draining: false,
        capabilities: CAPABILITIES,
      });
      stageCmd2 = batch.find((c) => c.jobId === stageJob2.id);
      if (batch.length === 0) break;
    }
    assert.ok(stageCmd2, 'W7 2nd STAGE_TASK must be claimed by runner');
    const stageRes2 = await applyIntegrationJobResult(stack.db, {
      jobId: stageCmd2.jobId,
      ownerId: w.ownerId,
      runnerId: w.runnerId,
      body: {
        claimGeneration: stageCmd2.claimGeneration,
        leaseOwner: stageCmd2.leaseOwner,
        state: 'LANDED',
        phase: 'VERIFY',
        sourceSha: FIX2_SHA,
        testedSha: FIX2_SHA,
        testedTreeSha: sha('f'),
        landedSha: FIX2_SHA,
        landedTreeSha: sha('f'),
        upstreamSha: BASE,
        targetShaBefore: BASE,
      } as never,
    });
    assert.ok(stageRes2.after?.w7ReentryCandidateId);
    const c3Id = stageRes2.after!.w7ReentryCandidateId!;

    // ── Round 3 (max 2 rounds already spent): C3 hits CONFLICT -> ROUNDS_EXHAUSTED -> Coordinator!
    const prep3 = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c3Id,
      outcome: 'CONFLICT',
      conflicts: ['src/web/src/Settings.tsx'],
    });
    assert.equal(prep3.state, 'CONFLICT');
    assert.ok(prep3.openItemId);

    const item3 = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: prep3.openItemId! } });
    assert.equal(item3.assignee, 'COORDINATOR');
    assert.equal(item3.workSessionReturnReason, 'ROUNDS_EXHAUSTED');
    assert.ok(item3.workSessionReturnedAt);

    // Author session must NOT be revived a 3rd time!
    const authorStillEnded = await prisma.session.findUniqueOrThrow({ where: { id: author.sessionId } });
    assert.ok(authorStillEnded.finishedAt, 'author session must stay ended after 2 rounds exhausted');
    const fixTurn3 = await prisma.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId: author.sessionId, clientTurnId: landingFixTurnId(c3Id) } },
    });
    assert.equal(fixTurn3, null);

    // Coordinator receives the handed-back item with ROUNDS_EXHAUSTED preface!
    const coordTurns = await prisma.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, seq: { gt: 1 } },
    });
    assert.equal(coordTurns.length, 1);
    assert.match(coordTurns[0]!.content ?? '', /ROUNDS_EXHAUSTED/);
    assert.match(coordTurns[0]!.content ?? '', /src\/web\/src\/Settings\.tsx/);
  });

  await t.test('2. Single-task CONFLICT resumes author session and NO_NEW_COMMIT hands back to Coordinator', async () => {
    const w = await seedWorld(prisma, 'single-conflict');
    const BASE = sha('1');
    const ORIG = sha('d');
    const BRANCH = `orbit/w7-conflict-${RUN}`;
    const author = await createTaskDoneAuthorSession(prisma, w, {
      title: 'Refactor router',
      branch: BRANCH,
      baseSha: BASE,
      deliveredSha: ORIG,
    });

    const c = await stack.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [author.taskId],
      sourceCommits: [{ taskId: author.taskId, sha: ORIG, ref: `refs/heads/orbit/task/${author.taskId}` }],
    });
    const prep = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: c.candidateId,
      outcome: 'CONFLICT',
      conflicts: ['src/router.ts'],
    });
    assert.equal(prep.state, 'CONFLICT');
    assert.ok(prep.openItemId);

    const fixTurn = await prisma.conversationTurn.findUniqueOrThrow({
      where: { sessionId_clientTurnId: { sessionId: author.sessionId, clientTurnId: landingFixTurnId(c.candidateId) } },
    });
    assert.match(fixTurn.content ?? '', /src\/router\.ts/);
    assert.equal(await prisma.conversationTurn.count({ where: { sessionId: w.coordinatorSessionId } }), 1);

    // Author ends turn without committing a new SHA (same ORIG SHA) -> NO_NEW_COMMIT hand-back to Coordinator!
    await completeAuthorFixAndFinalize(prisma, stack.api, w, {
      sessionId: author.sessionId,
      branch: BRANCH,
      baseSha: BASE,
      newBranchSha: ORIG,
      lastAssistantText: 'This conflict depends on another team PR; handing back.',
    });

    const itemAfter = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: prep.openItemId! } });
    assert.equal(itemAfter.workSessionReturnReason, 'NO_NEW_COMMIT');
    assert.ok(itemAfter.workSessionReturnedAt);
    const coordTurns = await prisma.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, seq: { gt: 1 } },
    });
    assert.equal(coordTurns.length, 1);
    assert.match(coordTurns[0]!.content ?? '', /NO_NEW_COMMIT/);
  });

  await t.test('3. Multi-task batch conflicts, baseline failures, GATE_SESSION_FAILED, and TARGET_MOVED_EXHAUSTED route to Coordinator with full step receipts', async () => {
    const w = await seedWorld(prisma, 'coordinator-routing');
    const BASE = sha('1');
    const taskA = await createTaskDoneAuthorSession(prisma, w, {
      title: 'Task A',
      branch: `orbit/a-${RUN}`,
      baseSha: BASE,
      deliveredSha: sha('a'),
    });
    const taskB = await createTaskDoneAuthorSession(prisma, w, {
      title: 'Task B',
      branch: `orbit/b-${RUN}`,
      baseSha: BASE,
      deliveredSha: sha('b'),
    });

    // 3a. Multi-task batch CONFLICT -> Coordinator directly (neither author revived).
    const batchC = await stack.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [taskA.taskId, taskB.taskId],
      sourceCommits: [
        { taskId: taskA.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${taskA.taskId}` },
        { taskId: taskB.taskId, sha: sha('b'), ref: `refs/heads/orbit/task/${taskB.taskId}` },
      ],
    });
    const batchPrep = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: batchC.candidateId,
      outcome: 'CONFLICT',
      conflicts: ['src/shared.ts'],
    });
    const batchItem = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: batchPrep.openItemId! } });
    assert.equal(batchItem.assignee, 'COORDINATOR');
    assert.equal(batchItem.workSessionId, null);
    assert.ok((await prisma.session.findUniqueOrThrow({ where: { id: taskA.sessionId } })).finishedAt);
    assert.ok((await prisma.session.findUniqueOrThrow({ where: { id: taskB.sessionId } })).finishedAt);

    // 3b. Baseline failure on a single-task candidate -> Coordinator directly with full step receipts (author NOT revived).
    const baseC = await stack.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [taskA.taskId],
      sourceCommits: [{ taskId: taskA.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${taskA.taskId}` }],
    });
    const basePrep = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: baseC.candidateId,
      outcome: 'READY',
      baseSha: BASE,
      candidateCommitSha: sha('2'),
      candidateTreeSha: sha('3'),
    });
    const basePlan = await stack.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: baseC.candidateId,
      actingSessionId: basePrep.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Run baseline check',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{ kind: 'SHELL', id: 'base-shell', name: 'Baseline suite', command: 'npm test', why: 'Verify' }],
        }],
      },
    });
    await stack.candidates.onShellStepCompleted({
      ownerId: w.ownerId,
      integrationJobId: basePlan.shellJobsQueued[0]!,
      jobState: 'CHECK_FAILED',
      exitCode: 1,
      summary: 'main baseline already red in unrelated spec',
    });
    const baseJudging = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: baseC.candidateId } });
    const baseVerdict = await stack.policyGate.recordVerdict({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: baseC.candidateId,
      actingSessionId: baseJudging.policySessionId!,
      rawVerdict: {
        verdict: 'FAIL',
        summary: 'Failure is pre-existing on main baseline.',
        baselineFailure: true,
      },
    });
    assert.equal(baseVerdict.routedTo, 'COORDINATOR');
    const baseItem = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: baseVerdict.openItemId! } });
    assert.equal(baseItem.assignee, 'COORDINATOR');
    assert.equal(baseItem.workSessionId, null);
    assert.equal((baseItem.payload as { failureCode?: string }).failureCode, 'BASELINE_FAILED');
    assert.equal((baseItem.payload as { stepReceipts?: unknown[] }).stepReceipts?.length, 1);
    assert.ok((await prisma.session.findUniqueOrThrow({ where: { id: taskA.sessionId } })).finishedAt);

    // 3c. GATE_SESSION_FAILED (POLICY_GATE fails twice in JUDGING) -> Coordinator with full step receipts.
    const gateC = await stack.candidates.createCandidate({
      ownerId: w.ownerId,
      projectId: w.projectId,
      codebaseId: w.codebaseId,
      sourceTaskIds: [taskA.taskId],
      sourceCommits: [{ taskId: taskA.taskId, sha: sha('a'), ref: `refs/heads/orbit/task/${taskA.taskId}` }],
    });
    const gatePrep = await stack.candidates.onPrepareCompleted({
      ownerId: w.ownerId,
      candidateId: gateC.candidateId,
      outcome: 'READY',
      baseSha: BASE,
      candidateCommitSha: sha('4'),
      candidateTreeSha: sha('5'),
    });
    const gatePlan = await stack.policyGate.submitPlan({
      ownerId: w.ownerId,
      projectId: w.projectId,
      candidateId: gateC.candidateId,
      actingSessionId: gatePrep.policySessionId!,
      rawPlan: {
        riskLevel: 'LOW',
        rationale: 'Verify build',
        staticDiffFindings: [],
        wikiSourcesUsed: [],
        explicitlySkipped: [],
        stages: [{
          stageIndex: 0,
          steps: [{ kind: 'SHELL', id: 'build', name: 'Build check', command: 'npm run build', why: 'Compile' }],
        }],
      },
    });
    await stack.candidates.onShellStepCompleted({
      ownerId: w.ownerId,
      integrationJobId: gatePlan.shellJobsQueued[0]!,
      jobState: 'READY',
      exitCode: 0,
      summary: 'build succeeded',
    });
    const gateJ1 = await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: gateC.candidateId } });
    const retryRes = await stack.policyGate.handlePolicyGateSessionEnded(gateJ1.policySessionId!, 'CRASH');
    assert.equal(retryRes.action, 'RETRIED');
    const failRes = await stack.policyGate.handlePolicyGateSessionEnded(retryRes.nextPolicySessionId!, 'REAP');
    assert.equal(failRes.action, 'GATE_SESSION_FAILED');
    assert.ok(failRes.openItemId);

    const gateItem = await prisma.projectOpenItem.findUniqueOrThrow({ where: { id: failRes.openItemId! } });
    assert.equal(gateItem.assignee, 'COORDINATOR');
    assert.equal(gateItem.workSessionId, null);
    assert.equal((gateItem.payload as { failureCode?: string }).failureCode, 'GATE_SESSION_FAILED');
    const gateReceipts = (gateItem.payload as { stepReceipts?: Array<{ name: string; status: string }> }).stepReceipts ?? [];
    assert.equal(gateReceipts.length, 1);
    assert.equal(gateReceipts[0]!.name, 'Build check');
    assert.equal(gateReceipts[0]!.status, 'PASSED');

    // Coordinator received turns for all three Coordinator-routed exceptions (batch conflict, baseline, GATE_SESSION_FAILED).
    const coordTurns = await prisma.conversationTurn.findMany({
      where: { sessionId: w.coordinatorSessionId, seq: { gt: 1 } },
      orderBy: { seq: 'asc' },
    });
    assert.equal(coordTurns.length, 3);
    assert.match(coordTurns[0]!.content ?? '', /src\/shared\.ts/);
    assert.match(coordTurns[1]!.content ?? '', /BASELINE_FAILED/);
    assert.match(coordTurns[1]!.content ?? '', /Baseline suite/);
    assert.match(coordTurns[2]!.content ?? '', /GATE_SESSION_FAILED/);
    assert.match(coordTurns[2]!.content ?? '', /Build check/);
  });
});
