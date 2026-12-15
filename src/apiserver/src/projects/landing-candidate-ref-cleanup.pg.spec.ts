/**
 * Holding refs of re-gated (SUPERSEDED) landing candidates are cleaned up (migration 2308,
 * `landing-candidate-ref-cleanup.ts`; task 35E31HnCBDk7xaJZblRGn). Real services against PostgreSQL:
 *
 *   1. A policy edit re-gates a waiting candidate (SUPERSEDED + a PREPARING replacement). The
 *      replacement's PREPARE_CANDIDATE claim, handed out by the real IntegrationJobRelay, names the
 *      superseded candidate's `refs/heads/orbit/candidate/<id>` for deletion, and never a LANDED or a
 *      live candidate's ref, nor another codebase's.
 *   2. The runner's answer records the superseded ref as gone; refs of a LANDED and a live candidate that
 *      a runner wrongly reports are not recorded.
 *   3. A second PREPARE_CANDIDATE claim names nothing more, and the same answer again records nothing.
 *   4. A retired candidate whose landing still has a job in flight is not named until it ends.
 *
 * The git side (the runner deleting exactly the named refs) is runner-go's
 * TestPrepareCandidateDeletesRetiredHoldingRefs.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/landing-candidate-ref-cleanup.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  ProjectStatus,
  RunnerStatus,
  SessionDispatchOrigin,
  type PrismaClient,
} from '@prisma/client';
import { AgentProvider } from '@orbit/shared';
import { Client } from 'pg';

import { hashPassword } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { IntegrationJobRelay } from '../runner-api/integration-job-relay';
import { reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import {
  assertCoordinatorPgUrlIsIsolated,
  verifyCoordinatorPgIdentity,
} from './coordinator-pg-test-safety';
import { candidateHoldingRef } from './landing-candidate';
import { retiredCandidateRefsFor } from './landing-candidate-ref-cleanup';
import { settleRegatedLandings } from './landing-owner-reach';
import { ensureLandingSession } from './landing-session';
import { taskHoldingRef } from './project-integration-job';
import { updateProjectLandingPolicy } from './project-landing-policy';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const SHA = (ch: string) => ch.repeat(40);
const RUN = randomUUID().slice(0, 8);
const QUIET = { log() {}, warn() {}, error() {}, debug() {}, verbose() {} } as never;
const CAPABILITIES = ['integration-job/v1', 'integration-progress/v2'];

test('Retired landing candidates: holding refs named once, never a landed or live one', {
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
    data: { id: ownerId, email: `rc-owner-${RUN}@test.invalid`, name: 'RC Owner', passwordHash: hashPassword('pw') },
  });
  const runnerId = randomUUID();
  await prisma.runner.create({
    data: {
      id: runnerId, ownerId, name: `rc-runner-${RUN}`, tokenHash: SHA('9').slice(0, 64), status: RunnerStatus.ONLINE,
      capabilities: CAPABILITIES, capabilitiesReportedAt: new Date(), lastHeartbeatAt: new Date(),
    },
  });
  const repoUrl = `https://github.com/acme/rc-landing-${RUN}`;
  const workspaceId = randomUUID();
  await prisma.workspace.create({
    data: { id: workspaceId, ownerId, runnerId, name: `rc-ws-${RUN}`, workDir: `/tmp/rc-${RUN}`, repoUrl, enabled: true },
  });
  await reconcileMachineFromWorkspace(prisma, workspaceId);
  const relay = new IntegrationJobRelay(db);

  async function makeProject(label: string) {
    const coordinatorSessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: coordinatorSessionId, ownerId, creatorId: ownerId, workspaceId, assignedRunnerId: runnerId,
        title: `${label} coordinator`, prompt: 'coordinator', provider: AgentProvider.CLAUDE, engine: AgentProvider.CLAUDE,
        model: 'claude-opus-5-5', dispatchOrigin: SessionDispatchOrigin.USER, openedBy: 'COORDINATOR',
      },
    });
    const projectId = randomUUID();
    await prisma.project.create({
      data: {
        id: projectId, ownerId, title: `RC ${label}`, status: ProjectStatus.OPEN, coordinatorSessionId,
        coordinatorWorkspaceId: workspaceId,
      },
    });
    const codebaseId = randomUUID();
    await prisma.projectCodebase.create({
      data: {
        id: codebaseId, projectId, ownerId, slot: 'primary', canonicalRepoUrl: `${repoUrl}-${label}`,
        rootCommitSha: SHA('a'), upstreamRef: 'refs/heads/main', integrationRef: 'refs/heads/main',
        integrationRefSource: 'EXPLICIT', deliveryMode: 'PLATFORM', refAuthority: 'REMOTE',
      },
    });
    await prisma.projectLandingPolicy.create({
      data: {
        projectId, ownerId, policyText: 'Run the stages; the owner approves landing to main.', authority: 'ASK_OWNER',
        policyRevision: 1, confirmedAt: new Date(), confirmedByUserId: ownerId, hardGuardrails: [],
      },
    });
    return { projectId, codebaseId, coordinatorSessionId, serialKey: `${repoUrl}-${label}#refs/heads/main` };
  }
  type Fixture = Awaited<ReturnType<typeof makeProject>>;

  let episode = 1;
  /** A candidate at `state` with its own holding ref and its landing's PREPARE_CANDIDATE in `jobState`. */
  async function seedCandidate(p: Fixture, state: string, jobState = 'READY') {
    const candidateId = randomUUID();
    const landingId = randomUUID();
    const taskId = randomUUID();
    const terminal = !['PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING', 'AWAITING_OWNER', 'LANDING', 'PULL_REQUEST'].includes(state);
    await prisma.projectLanding.create({
      data: { id: landingId, ownerId, projectId: p.projectId, codebaseId: p.codebaseId, subject: 'CANDIDATE', episode: episode++, sessionId: randomUUID() },
    });
    await ensureLandingSession(db, landingId);
    await prisma.projectLandingCandidate.create({
      data: {
        id: candidateId, projectId: p.projectId, codebaseId: p.codebaseId, ownerId, landingId,
        serialKey: `${p.serialKey}:${candidateId}`, policyRevision: 1, upstreamRef: 'refs/heads/main',
        sourceTaskIds: [taskId], sourceCommits: [{ taskId, sha: SHA('1'), ref: taskHoldingRef(taskId) }],
        baseSha: SHA('a'), candidateCommitSha: SHA('c'), candidateTreeSha: SHA('d'),
        candidateRef: candidateHoldingRef(candidateId), state,
        ...(state === 'AWAITING_OWNER' ? { gateVerdict: 'NEEDS_OWNER', needsOwnerReason: 'OWNER_JUDGMENT', ownerReviewHolder: 'OWNER' } : {}),
        ...(state === 'LANDED' ? { landedSha: SHA('c') } : {}),
        ...(terminal ? { settledAt: new Date() } : {}),
      },
    });
    const jobId = randomUUID();
    await prisma.projectIntegrationJob.create({
      data: {
        id: jobId, projectId: p.projectId, ownerId, codebaseId: p.codebaseId, kind: 'PREPARE_CANDIDATE', generation: 1,
        sessionId: p.coordinatorSessionId, landingId, serialKey: `candidate:${candidateId}:prepare`,
        targetRef: candidateHoldingRef(candidateId), upstreamRef: 'refs/heads/main',
        sourceRef: candidateHoldingRef(candidateId), state: jobState,
        idempotencyKey: `ij:v1:PREPARE_CANDIDATE:${candidateId}:1`,
      },
    });
    return { candidateId, landingId, jobId, ref: candidateHoldingRef(candidateId) };
  }

  /** Claim the one QUEUED PREPARE_CANDIDATE of `landingId` and answer it READY with `deleted`. */
  async function claimAndAnswer(landingId: string, deleted: string[] | undefined) {
    const job = await prisma.projectIntegrationJob.findFirstOrThrow({
      where: { landingId, kind: 'PREPARE_CANDIDATE', state: 'QUEUED' },
    });
    const leaseOwner = `lease-${job.id.slice(0, 8)}`;
    const claimed = await relay.dispatch({ runnerId, leaseOwner, draining: false, capabilities: CAPABILITIES });
    const cmd = claimed.find((c) => c.jobId === job.id);
    assert.ok(cmd, 'the PREPARE_CANDIDATE is handed out');
    const result = await relay.applyResult(job.id, runnerId, {
      claimGeneration: cmd.claimGeneration,
      leaseOwner,
      state: 'READY',
      phase: 'VERIFY',
      upstreamSha: SHA('a'),
      testedSha: SHA('e'),
      testedTreeSha: SHA('f'),
      ...(deleted ? { retiredCandidateRefsDeleted: deleted } : {}),
    }, ownerId);
    assert.equal(result.answer.accepted, true);
    return cmd;
  }

  const cleanupRows = () => prisma.projectLandingCandidateRefCleanup.findMany({
    where: { ownerId }, orderBy: { candidateId: 'asc' },
  });

  const p = await makeProject('regate');
  const other = await makeProject('other-codebase');
  const waiting = await seedCandidate(p, 'AWAITING_OWNER');
  const landed = await seedCandidate(p, 'LANDED');
  const live = await seedCandidate(p, 'VERIFYING');
  const elsewhere = await seedCandidate(other, 'SUPERSEDED');

  // ── 1. The re-gate, then the replacement's claim ─────────────────────────────────────────────
  const { regated } = await updateProjectLandingPolicy(db, ownerId, p.projectId,
    { policyText: 'Run every stage; gofmt allows drift on main.' }, undefined, QUIET);
  assert.deepEqual(regated.superseded.map((s) => s.candidateId), [waiting.candidateId]);
  await settleRegatedLandings(db, regated);
  assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: waiting.candidateId } })).state, 'SUPERSEDED');
  const replacement = await prisma.projectLandingCandidate.findFirstOrThrow({
    where: { projectId: p.projectId, state: 'PREPARING' },
  });

  await t.test('1-2. the replacement prepare names the superseded ref only, and records only it as gone', async () => {
    const cmd = await claimAndAnswer(replacement.landingId, [waiting.ref, landed.ref, live.ref, elsewhere.ref, 'refs/heads/main']);
    assert.deepEqual(cmd.retiredCandidateRefs, [waiting.ref],
      'only the superseded candidate: not the LANDED, the live, the replacement itself or another codebase');
    const rows = await cleanupRows();
    assert.deepEqual(rows.map((r) => r.candidateId), [waiting.candidateId], 'a LANDED or live ref reported gone is not recorded');
    assert.equal(rows[0]!.candidateRef, waiting.ref);
    assert.ok(rows[0]!.jobId, 'the reporting job is kept');
    // The LANDED and live candidates are as they were.
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: landed.candidateId } })).state, 'LANDED');
    assert.equal((await prisma.projectLandingCandidate.findUniqueOrThrow({ where: { id: live.candidateId } })).state, 'VERIFYING');
  });

  await t.test('3. a second run names nothing more and records nothing more', async () => {
    const before = await cleanupRows();
    const next = await seedCandidate(p, 'PREPARING', 'QUEUED');
    const cmd = await claimAndAnswer(next.landingId, [waiting.ref]);
    assert.equal(cmd.retiredCandidateRefs, undefined, 'nothing left to delete');
    assert.deepEqual(await cleanupRows(), before, 'the repeated answer writes nothing');
  });

  await t.test('4. a retired candidate whose landing still has a job in flight is not named until it ends', async () => {
    const cancelled = await seedCandidate(p, 'CANCELLED', 'RUNNING');
    assert.deepEqual(await retiredCandidateRefsFor(prisma, { ownerId, codebaseId: p.codebaseId }), [],
      'its PREPARE_CANDIDATE is still RUNNING');
    await prisma.projectIntegrationJob.update({ where: { id: cancelled.jobId }, data: { state: 'CANCELLED', finishedAt: new Date() } });
    assert.deepEqual(await retiredCandidateRefsFor(prisma, { ownerId, codebaseId: p.codebaseId }), [cancelled.ref]);
  });
});
