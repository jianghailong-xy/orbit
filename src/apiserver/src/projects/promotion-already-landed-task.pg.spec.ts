import { seedPromotionRequest } from '../test-support/promotion-request';
/**
 * A task whose landing found its work already on the project line gets a main receipt when the
 * project branch is merged into main.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/promotion-already-landed-task.pg.spec.ts
 *
 * WHAT WAS WRONG (project 356pdN9lE8BrVO0QzL5lK, 2026-12-01)
 * =========================================================
 * A check task committed nothing; its branch tip was another task's commit, already on the line, so
 * its LAND_TASK ended ALREADY_LANDED with no `landed_sha` and an ALREADY_MERGED line receipt. The
 * promotion carried it (`tasksOnTheLine` reads both results), but `upstreamReceiptWork` read LANDED
 * jobs only, so `writeUpstreamReceipts` skipped it. Its criterion stayed unlanded after the merge,
 * PROJECT_ACCEPTANCE_LANDED never fired, and the coordinator was not woken until a person asked.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { type PrismaClient } from '@prisma/client';
import { Client } from 'pg';
import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import type { QueueService } from '../queue/queue.service';
import type { RealtimeService } from '../realtime/realtime.service';
import { SessionsService } from '../sessions/sessions.service';
import { TasksService } from '../tasks/tasks.service';
import type { CompletionInputRouter } from './completion-input-router.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from './coordinator-pg-test-safety';
import { criteriaFromDefinitions } from './project-acceptance';
import { ProjectAcceptanceService } from './project-acceptance.service';
import { integrationIdempotencyKey, integrationSerialKey } from './project-integration-job';
import { applyPromotionJobResult, ProjectPromotionService } from './project-promotion.service';
import { ProjectsService } from './projects.service';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;
const sha = (nibble: string) => nibble.repeat(40);
const REPO_URL = 'ssh://git@example.invalid/promotion-already-landed-task';
const METHOD = 'Read it and say whether it holds';
const BUILT = 'the change is built';
const CHECKED = 'the change was checked';

test('a promotion writes a main receipt for a task whose landing was ALREADY_LANDED', {
  skip, concurrency: 1, timeout: 180_000,
}, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  t.after(async () => {
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const db = prisma as unknown as PrismaService;
  const realtime = new Proxy({}, { get: () => () => undefined }) as unknown as RealtimeService;
  const queue = { notifySessionQueued: () => undefined } as unknown as QueueService;
  const sessions = new SessionsService(db, queue, realtime);
  const acceptance = new ProjectAcceptanceService(db, sessions);
  const projects = new ProjectsService(db, acceptance, sessions);
  const completionInputs = {
    routeSettledUnmerged: async () => [],
    routeSettledProjects: async () => [],
    routeReadyCriteria: async () => [],
    routeUnlandedCriteria: async () => [],
    routeReadyDependents: async () => [],
    routeTaskExceptions: async () => [],
  } as unknown as CompletionInputRouter;
  const tasks = new TasksService(
    prisma as never,
    {} as never,
    { publishTaskChanged() {}, publishForUser() {}, publishTaskResync() {} } as never,
    undefined,
    completionInputs,
  );
  const promotions = new ProjectPromotionService(db);

  const ownerId = randomUUID();
  await prisma.user.create({
    data: { id: ownerId, email: `already-${ownerId}@promotion-already-landed-task.invalid`, name: 'owner', passwordHash: 'x' },
  });
  const projectId = randomUUID();
  await prisma.project.create({ data: { id: projectId, ownerId, title: 'a project with a task that committed nothing' } });
  const line = `project/${projectId.slice(0, 8)}`;
  const integrationRef = `refs/heads/${line}`;
  const codebase = await prisma.projectCodebase.create({
    data: {
      ownerId, projectId, canonicalRepoUrl: REPO_URL, upstreamRef: 'refs/heads/main', integrationRef,
      refAuthority: 'REMOTE', remoteName: 'origin', integrationRefSource: 'DEFAULT_RULE',
      integrationStartedAt: new Date(Date.now() - 3_600_000),
    },
    select: { id: true },
  });
  const [built, checked] = criteriaFromDefinitions((await projects.update(ownerId, projectId, {
    acceptanceCriteriaItems: [BUILT, CHECKED].map((text) => ({ text, verificationMethod: METHOD })),
  } as never)).acceptanceCriteriaItems);

  async function doneCodeTask(title: string, criterionKey: string) {
    const task = await tasks.create(ownerId, {
      title, projectId, criterionKey,
      completionCriterion: 'EXECUTABLE', acceptanceCommand: 'true', acceptanceExpectedExitCode: 0,
    } as never);
    const written = await prisma.task.updateMany({ where: { id: task.id, ownerId }, data: { status: 'DONE' } });
    assert.equal(written.count, 1);
    const branch = `orbit/${task.id.slice(0, 8)}`;
    const sessionId = randomUUID();
    await prisma.session.create({
      data: {
        id: sessionId, ownerId, creatorId: ownerId, taskId: task.id, title, prompt: title, branch,
        isolationStatus: 'worktree', turnState: null, startsTaskWork: true,
        finishedAt: new Date(Date.now() - 3_000_000), worktreeBranch: branch, worktreeDirty: false,
      },
    });
    return { taskId: task.id, sessionId, branch };
  }
  type Work = Awaited<ReturnType<typeof doneCodeTask>>;
  const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

  /** A LAND_TASK as the relay finishes it, and the line receipt it writes beside it. */
  async function landing(work: Work, input: {
    state: 'LANDED' | 'ALREADY_LANDED'; sourceSha: string; landedSha: string | null; at: Date;
  }) {
    const jobId = randomUUID();
    await prisma.projectIntegrationJob.create({
      data: {
        id: jobId, projectId, ownerId, codebaseId: codebase.id, kind: 'LAND_TASK', state: input.state, phase: 'VERIFY',
        taskId: work.taskId, sessionId: work.sessionId, generation: 1,
        serialKey: integrationSerialKey({ kind: 'LAND_TASK', canonicalRepoUrl: REPO_URL, targetRef: integrationRef, projectId }),
        targetRef: integrationRef, upstreamRef: 'refs/heads/main', sourceRef: `refs/heads/${work.branch}`,
        sourceSha: input.sourceSha, landedSha: input.landedSha, createdAt: input.at, finishedAt: input.at,
        ...(input.state === 'LANDED' ? { testedTreeSha: sha('6'), landedTreeSha: sha('6') } : {}),
        idempotencyKey: integrationIdempotencyKey({ kind: 'LAND_TASK', subjectId: work.taskId, generation: 1 }),
      },
    });
    await prisma.sessionMergeReceipt.create({
      data: {
        ownerId, sessionId: work.sessionId, taskId: work.taskId, projectId,
        result: input.state === 'LANDED' ? 'MERGED' : 'ALREADY_MERGED',
        sourceBranch: work.branch, sourceSha: input.sourceSha, targetBranch: line, targetShaBefore: sha('8'),
        targetShaAfter: input.landedSha ?? sha('1'), recordedBy: 'RUNNER', detail: { integrationJobId: jobId },
        idempotencyKey: randomUUID(), createdAt: input.at,
      },
    });
  }

  async function mainReceiptShas(work: Work): Promise<string[]> {
    const rows = await prisma.sessionMergeReceipt.findMany({
      where: { taskId: work.taskId, targetBranch: 'main' }, select: { sourceSha: true },
    });
    return rows.map((row) => row.sourceSha);
  }

  async function integrationState(taskId: string): Promise<string> {
    const read = await tasks.get(ownerId, taskId) as unknown as { integration: { state: string } };
    return read.integration.state;
  }

  async function criterionLanding(text: string): Promise<string> {
    const read = await projects.get(ownerId, projectId) as unknown as {
      acceptanceCriteriaItems: Array<{ id: string; text: string }>;
      derivedDone: { criteria: Array<{ definitionId: string; landing: string }> };
    };
    const item = read.acceptanceCriteriaItems.find((row) => row.text === text);
    assert.ok(item, `the project must state “${text}”`);
    const derived = read.derivedDone.criteria.find((row) => row.definitionId === item.id);
    assert.ok(derived, `derivedDone must answer for “${text}”`);
    return derived.landing;
  }

  // The build lands and moves the line; the check's branch tip is that same commit, so its landing
  // finds it there already and moves nothing.
  const build = await doneCodeTask('build the change', built!.key);
  const check = await doneCodeTask('check the change, committing nothing', checked!.key);
  await landing(build, { state: 'LANDED', sourceSha: sha('a'), landedSha: sha('1'), at: at(50) });
  await landing(check, { state: 'ALREADY_LANDED', sourceSha: sha('a'), landedSha: null, at: at(40) });

  await seedPromotionRequest(prisma, projectId);
  const made = await promotions.considerCandidate(projectId);
  assert.ok(made, 'the line\'s tip is offered');
  const candidate = await prisma.projectPromotion.findUniqueOrThrow({
    where: { id: made.promotionId }, select: { sourceSha: true, includedTaskIds: true },
  });
  assert.deepEqual([...candidate.includedTaskIds].sort(), [build.taskId, check.taskId].sort(),
    'the candidate carries both tasks');

  await prisma.projectPromotion.update({
    where: { id: made.promotionId },
    data: { state: 'CONFIRMED', confirmedByUserId: ownerId, confirmedAt: new Date(), upstreamShaChecked: sha('e') },
  });
  const outcome = await prisma.$transaction((tx) => applyPromotionJobResult(tx, {
    promotionId: made.promotionId, jobId: randomUUID(), jobKind: 'LAND_PROMOTION', runnerId: null, state: 'LANDED',
    upstreamSha: sha('e'), sourceSha: candidate.sourceSha, testedSha: sha('9'), testedTreeSha: sha('5'),
    landedSha: sha('9'), targetShaBefore: sha('e'), aheadOfUpstream: 1, filesChanged: 1,
    checks: [], conflicts: [], cancelRequested: false, errorCode: null, movedCommitsReported: false,
  }));
  assert.equal(outcome?.state, 'MERGED');

  assert.deepEqual(await mainReceiptShas(build), [sha('1')], 'the landed task names where its landing left the line');
  assert.deepEqual(await mainReceiptShas(check), [sha('a')],
    'the ALREADY_LANDED task gets a main receipt naming the commit its landing found on the line');
  assert.equal(await integrationState(check.taskId), 'ON_UPSTREAM');
  assert.equal(await criterionLanding(CHECKED), 'LANDED', 'its criterion is on main after the merge');
  assert.equal(await criterionLanding(BUILT), 'LANDED');
});
