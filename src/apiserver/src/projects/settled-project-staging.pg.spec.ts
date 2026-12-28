/**
 * Staging ends with its project (`settled-project-staging.ts`): every path that makes a project DONE, what the pass
 * clears that was left before, what the reads say, what a DONE project keeps, and staging again after a reopen.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, test } from 'node:test';

import { Prisma, ProjectStatus } from '@prisma/client';

import {
  claimJobs, codeTask, connectStaging, endingOf, finishTask, heldSlots, MAIN_SYNC_CONFLICT, nextSha, projectStatus,
  receipt, reportJob, STAGED, stagedTask, stageJobs, stagingWorld, syncItems, type StagingStack, type StagingWorld,
} from '../test-support/settled-staging-world';
import { storeDoneOverOpen } from './landing-regression-repair';
import { lineSyncDedupeKey } from './line-sync-hold';
import { storeDerivedProjectStatus } from './project-done-derived';
import { queueLandingRetry } from './project-integration-job';
import { readProjectListBindings } from './project-integration-line';
import { readClosedProjectsLanding } from './project-list-rollup';
import { readTaskIntegrationViews } from './project-task-integration';
import { endStagingOfDoneProject, runSettledStagingPass } from './settled-project-staging';

const URL = process.env.COORDINATOR_PG_URL;
const options = { skip: !URL, timeout: 300_000 };

let connected: Promise<StagingStack> | undefined;
const stackOf = () => (connected ??= connectStaging(URL!));
after(async () => { if (connected) await (await connected).db.$disconnect(); });

/** DONE as it was written before staging ended with it: the row alone. */
const leftDone = (stack: StagingStack, w: StagingWorld) => stack.db.project.update({
  where: { id: w.projectId }, data: { status: 'DONE', doneBy: 'DERIVED', doneAt: new Date(Date.now() - 86_400_000) },
});

/** Every row the end of staging may write, or must not. */
const everything = (stack: StagingStack, w: StagingWorld) => Promise.all([
  stack.db.projectIntegrationJob.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
  stack.db.projectIntegrationJobEvent.findMany({ where: { job: { projectId: w.projectId } }, orderBy: { id: 'asc' } }),
  stack.db.projectOpenItem.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
  stack.db.projectLandingCandidate.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
  stack.db.projectPromotion.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
  stack.db.sessionMergeReceipt.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
  stack.db.task.findMany({ where: { projectId: w.projectId }, orderBy: { id: 'asc' } }),
]);

const stateOf = async (stack: StagingStack, taskId: string) => (await stageJobs(stack, taskId)).map((job) => job.state);

const views = async (stack: StagingStack, w: StagingWorld, taskId: string) => ({
  list: (await readProjectListBindings(stack.prisma, [w.projectId])).get(w.projectId)?.integration,
  page: await stack.projects.integration(w.ownerId, w.projectId),
  task: (await readTaskIntegrationViews(stack.prisma, w.ownerId, w.projectId, [taskId])).get(taskId)!,
});

const DONE_PATHS: Array<[string, (stack: StagingStack, w: StagingWorld) => Promise<unknown>]> = [
  ['the facts (storeDerivedProjectStatus)', (stack, w) => storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId)],
  ['the owner’s Done (recordProjectDone)', (stack, w) => stack.acceptance.recordProjectDone(w.ownerId, w.projectId,
    { criteriaDigest: w.digest, acceptedGaps: [] })],
  ['the project page (ProjectsService.update)', (stack, w) => stack.projects.update(w.ownerId, w.projectId,
    { status: ProjectStatus.DONE } as never)],
  ['the start-up repair (storeDoneOverOpen)', (stack, w) => storeDoneOverOpen(stack.prisma, w.ownerId, w.projectId)],
];

for (const [name, makeDone] of DONE_PATHS) {
  test(`DONE by ${name}: a queued job ends, a running one is stopped and frees the slot, and none is queued after`,
    options, async () => {
      const stack = await stackOf();
      const w = await stagingWorld(stack, 'path');
      const running = await stagedTask(stack, w, 'running');
      const queued = await stagedTask(stack, w, 'queued');
      const [job] = await claimJobs(stack, w);
      assert.equal(job?.jobId, (await stageJobs(stack, running.taskId))[0]!.id);

      await makeDone(stack, w);
      assert.equal(await projectStatus(stack, w), 'DONE');

      const [ended] = await stageJobs(stack, queued.taskId);
      assert.equal(ended!.state, 'CANCELLED');
      assert.match((await endingOf(stack, ended!.id))?.reason ?? '', /^The project is done/);
      const [asked] = await stageJobs(stack, running.taskId);
      assert.equal(asked!.state, 'RUNNING', 'its runner still holds the claim');
      assert.ok(asked!.cancelRequestedAt, 'and was asked to give it up');
      assert.equal((await endingOf(stack, asked!.id))?.kind, 'STOP_REQUESTED');
      assert.deepEqual(await claimJobs(stack, w), [], 'nothing else starts');

      await reportJob(stack, w, job!, { state: 'CANCELLED' });
      assert.deepEqual(await heldSlots(stack, w), [], 'no claim and no slot is held');

      const late = await codeTask(stack, w, 'finished after');
      const answer = await finishTask(stack, w, late);
      assert.deepEqual(answer, { enqueued: false, reason: 'PROJECT_DONE', projectId: w.projectId });
      const retried = await stack.db.$transaction((tx) => queueLandingRetry(tx, {
        ownerId: w.ownerId, projectId: w.projectId, taskId: queued.taskId, cause: 'RETRY', forceStageTask: true,
      }));
      assert.equal(retried, null, 'a retry door queues none either');
      assert.deepEqual(await heldSlots(stack, w), []);
      assert.deepEqual(await claimJobs(stack, w), []);
    });
}

test('a running job that had already pushed when its project became DONE lands, and queues nothing', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'pushed');
  const task = await stagedTask(stack, w, 'pushed');
  const [job] = await claimJobs(stack, w);
  await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
  await reportJob(stack, w, job!, STAGED);
  assert.deepEqual(await stateOf(stack, task.taskId), ['LANDED'], 'what reached the branch is recorded');
  assert.deepEqual(await heldSlots(stack, w), []);
});

test('a silent runner holds nothing: silent at DONE it is ended there, silent after the stop by the pass', options, async () => {
  const stack = await stackOf();
  const silence = (jobId: string) => stack.db.$executeRaw(Prisma.sql`
    UPDATE "project_integration_job" SET "claimed_at" = now() - interval '9 hours', "started_at" = now() - interval '9 hours',
           "heartbeat_at" = now() - interval '8 hours' WHERE "id" = ${jobId}::uuid`);
  for (const when of ['before', 'after'] as const) {
    const w = await stagingWorld(stack, `silent-${when}`);
    const task = await stagedTask(stack, w, when);
    const [job] = await claimJobs(stack, w);
    if (when === 'before') await silence(job!.jobId);
    await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
    if (when === 'after') {
      assert.deepEqual(await stateOf(stack, task.taskId), ['RUNNING'], 'CONTROL: asked, not ended');
      await silence(job!.jobId);
      await runSettledStagingPass(stack.prisma);
    }
    assert.deepEqual(await stateOf(stack, task.taskId), ['ERROR'], when);
    assert.deepEqual(await heldSlots(stack, w), [], when);
  }
});

test('an enqueue and a DONE that meet: whichever commits first, no staging is left', options, async () => {
  const stack = await stackOf();
  const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

  const first = await stagingWorld(stack, 'race-enqueue');
  const queued = await codeTask(stack, first, 'enqueued first');
  let done: Promise<unknown> = Promise.resolve();
  await stack.db.$transaction(async (tx) => {
    const inner = { ...stack, db: { $transaction: (run: (client: unknown) => unknown) => run(tx) } } as unknown as StagingStack;
    assert.equal((await finishTask(inner, first, queued)).enqueued, true);
    done = storeDerivedProjectStatus(stack.prisma, first.ownerId, first.projectId);
    await settle();
    assert.equal(await projectStatus(stack, first), 'DONE', 'CONTROL: DONE committed while the enqueue was open');
  }, { timeout: 20_000 });
  await done;
  assert.deepEqual(await stateOf(stack, queued.taskId), ['CANCELLED']);

  const second = await stagingWorld(stack, 'race-done');
  const refused = await codeTask(stack, second, 'enqueued second');
  let finish: Promise<unknown> = Promise.resolve();
  await stack.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "project_codebase" WHERE "project_id" = ${second.projectId}::uuid FOR UPDATE`;
    finish = finishTask(stack, second, refused);
    await settle();
    await tx.project.update({ where: { id: second.projectId }, data: { status: 'DONE' } });
  }, { timeout: 20_000 });
  assert.equal(((await finish) as { reason?: string }).reason, 'PROJECT_DONE');
  assert.deepEqual(await heldSlots(stack, second), []);
});

test('leftovers from before: hidden at once, cleared by the first pass, and a second pass changes nothing', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'leftover');
  const task = await stagedTask(stack, w, 'left waiting');
  const other = await stagedTask(stack, w, 'left queued');
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, MAIN_SYNC_CONFLICT);

  const open = await views(stack, w, task.taskId);
  assert.equal(open.list?.activeJobCount, 2, 'CONTROL: an OPEN project shows both');
  assert.equal(open.list?.inFlight?.blockingReason?.code, 'WAITING_MAIN_SYNC');
  assert.equal(open.page.queuedCount, 2);
  assert.equal(open.task.state, 'QUEUED');

  await leftDone(stack, w);
  const assertHidden = async (when: string) => {
    const read = await views(stack, w, task.taskId);
    assert.equal(read.list?.activeJobCount, 0, when);
    assert.equal(read.list?.inFlight, undefined, when);
    assert.equal(read.list?.activeCandidate, undefined, when);
    assert.deepEqual([read.page.inFlight, read.page.inFlightJobs, read.page.queuedCount, read.page.integratingCount],
      [null, [], 0, 0], when);
    assert.equal(read.task.state, 'NOT_APPLICABLE', `${when}: done, and neither queued nor landed`);
    assert.deepEqual(await readClosedProjectsLanding(stack.prisma, w.ownerId), [], `${when}: off the session list`);
  };
  await assertHidden('before the pass');
  assert.equal((await heldSlots(stack, w)).length, 2, 'CONTROL: the jobs are still there');

  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 3, restaged: 0 }, 'two jobs and their item');
  assert.deepEqual(await heldSlots(stack, w), []);
  for (const id of [task.taskId, other.taskId]) {
    const last = (await stageJobs(stack, id)).at(-1)!;
    assert.equal(last.state, 'CANCELLED');
    assert.match((await endingOf(stack, last.id))?.reason ?? '', /^The project is done/);
  }
  const [item] = await syncItems(stack, w.projectId);
  assert.deepEqual([item!.state, item!.resolvedBy], ['SUPERSEDED', 'PLATFORM']);
  assert.match(item!.resolutionNote ?? '', /^The project is done/);
  await assertHidden('after the pass');

  const cleared = await everything(stack, w);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
  assert.deepEqual(await everything(stack, w), cleared, 'a second pass writes nothing');
});

test('an active project with a real main conflict is left exactly as it is', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'active');
  const task = await stagedTask(stack, w, 'blocked');
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, MAIN_SYNC_CONFLICT);
  const before = await everything(stack, w);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual(await endStagingOfDoneProject(stack.prisma, w.projectId), { jobs: 0, items: 0 });
  assert.deepEqual(await everything(stack, w), before);
  const read = await views(stack, w, task.taskId);
  assert.equal(read.list?.inFlight?.blockingReason?.code, 'WAITING_MAIN_SYNC');
  assert.equal(read.task.state, 'QUEUED');
});

test('a DONE project keeps what carries work to main: v1 landings, promotions, candidates, their item, and unlanded work',
  options, async () => {
    const stack = await stackOf();
    const w = await stagingWorld(stack, 'keeps');
    const staged = await stagedTask(stack, w, 'staged, not on main');
    const [stage] = await claimJobs(stack, w);
    await reportJob(stack, w, stage!, STAGED);
    const unstaged = await stagedTask(stack, w, 'never staged');
    const v1 = await codeTask(stack, w, 'a v1 landing');
    const [line] = await stageJobs(stack, unstaged.taskId);
    const codebaseId = (await stack.db.projectCodebase.findFirstOrThrow({ where: { projectId: w.projectId } })).id;
    const base = {
      projectId: w.projectId, ownerId: w.ownerId, codebaseId, sessionId: v1.sessionId, targetRef: 'refs/heads/main',
      upstreamRef: 'refs/heads/main', sourceRef: `refs/heads/${v1.branch}`, runnerId: w.runnerId,
    };
    const land = await stack.db.projectIntegrationJob.create({ data: {
      ...base, kind: 'LAND_TASK', taskId: v1.taskId, serialKey: line!.serialKey, idempotencyKey: randomUUID(),
    } });
    const promotion = await stack.db.projectPromotion.create({ data: {
      projectId: w.projectId, ownerId: w.ownerId, codebaseId, sourceKind: 'PROJECT_BRANCH', sourceRef: 'refs/heads/project/x',
      upstreamRef: 'refs/heads/main', state: 'CHECKING',
    } });
    await stack.db.projectIntegrationJob.create({ data: {
      ...base, kind: 'CHECK_PROMOTION', promotionId: promotion.id, serialKey: `${line!.serialKey}#check`, idempotencyKey: randomUUID(),
    } });
    const landing = await stack.db.projectLanding.create({ data: {
      id: randomUUID(), projectId: w.projectId, ownerId: w.ownerId, codebaseId, subject: 'CANDIDATE', episode: 1, sessionId: randomUUID(),
    } });
    await stack.db.projectLandingCandidate.create({ data: {
      projectId: w.projectId, ownerId: w.ownerId, codebaseId, landingId: landing.id, serialKey: `${line!.serialKey}#main`,
      policyRevision: 1, upstreamRef: 'refs/heads/main', sourceTaskIds: [staged.taskId],
      sourceCommits: [{ taskId: staged.taskId, sha: nextSha(), ref: 'refs/heads/project/x' }], baseSha: nextSha(), state: 'PREPARING',
    } });
    await stack.db.projectIntegrationJob.create({ data: {
      ...base, kind: 'PREPARE_CANDIDATE', landingId: landing.id, serialKey: `${line!.serialKey}#main`, idempotencyKey: randomUUID(),
    } });
    // The line-sync item: the v1 landing waits for it as well as the staging.
    await stack.db.projectOpenItem.create({ data: {
      projectId: w.projectId, ownerId: w.ownerId, kind: 'INTEGRATION_CONFLICT', assignee: 'COORDINATOR',
      assigneeReason: 'DEFAULT', integrationJobId: stage!.jobId, dedupeKey: lineSyncDedupeKey(line!.serialKey),
      title: 'Merge conflict: syncing main', payload: {}, waitingSince: new Date(), assignedAt: new Date(),
    } });

    const [jobs, , items, candidates, promotions, receipts, tasks] = await everything(stack, w);
    const page = await views(stack, w, staged.taskId);
    await stack.acceptance.recordProjectDone(w.ownerId, w.projectId, {
      criteriaDigest: w.digest, acceptedGaps: [{ criterionKey: `project:${w.projectId}`, title: 'Not on main yet', whyNotProven: 'later' }],
    } as never);
    await runSettledStagingPass(stack.prisma);
    const [jobsNow, , itemsNow, candidatesNow, promotionsNow, receiptsNow, tasksNow] = await everything(stack, w);
    const others = (rows: typeof jobs) => rows.filter((row) => row.id !== line!.id);
    assert.deepEqual(others(jobsNow), others(jobs), 'every job but the queued staging is untouched');
    assert.equal(jobsNow.find((row) => row.id === line!.id)!.state, 'CANCELLED');
    assert.deepEqual(itemsNow, items, 'the item stays: the v1 landing waits for it');
    assert.deepEqual([candidatesNow, promotionsNow, receiptsNow, tasksNow], [candidates, promotions, receipts, tasks]);

    const now = await views(stack, w, staged.taskId);
    assert.deepEqual(now.list?.activeCandidate?.candidateId, page.list?.activeCandidate?.candidateId, 'the candidate still shows');
    assert.deepEqual(now.page.inFlightJobs!.map((job) => job.kind).sort(), ['CHECK_PROMOTION', 'LAND_TASK', 'PREPARE_CANDIDATE']);
    assert.ok(now.page.inFlightJobs!.some((job) => job.jobId === land.id));
    assert.equal(now.task.state, 'ON_INTEGRATION_LINE', 'staged work still reads as on the project branch, not on main');
    // Work not on main is told apart by its own landing fact, and says where it is.
    const reason = (await endingOf(stack, line!.id))?.reason ?? '';
    assert.match(reason, /no record that this task's work reached main/);
    assert.ok(reason.includes(unstaged.branch), reason);
    assert.equal((await views(stack, w, unstaged.taskId)).task.state, 'NOT_APPLICABLE', 'done, and not said to be landed');
  });

test('the reason says so when the task’s work is on main', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'on-main');
  const task = await stagedTask(stack, w, 'merged by hand');
  await stack.db.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { confirmedAt: null, confirmedByUserId: null } });
  await receipt(stack, w, task.sessionId, 'main');
  await stack.db.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { confirmedAt: new Date(), confirmedByUserId: w.ownerId } });
  await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
  assert.match((await endingOf(stack, (await stageJobs(stack, task.taskId))[0]!.id))?.reason ?? '', /This task's work is on main\.$/);
});

test('reopened: what the DONE cancelled, stopped or refused is staged again, once; a failure of its own is not', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'reopen');
  const failed = await stagedTask(stack, w, 'failed by itself');
  const [red] = await claimJobs(stack, w);
  await reportJob(stack, w, red!, { ...MAIN_SYNC_CONFLICT, phase: 'REBASE' });
  const stopped = await stagedTask(stack, w, 'stopped');
  const cancelled = await stagedTask(stack, w, 'cancelled');
  const [running] = await claimJobs(stack, w);
  assert.equal(running!.jobId, (await stageJobs(stack, stopped.taskId))[0]!.id);
  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.DONE } as never);
  await reportJob(stack, w, running!, { state: 'CANCELLED' });
  const refused = await codeTask(stack, w, 'refused');
  await finishTask(stack, w, refused);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 }, 'nothing while it is DONE');

  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 3 });
  for (const task of [stopped, cancelled, refused]) {
    assert.deepEqual(await stateOf(stack, task.taskId), ['CANCELLED', 'QUEUED']);
  }
  assert.deepEqual(await stateOf(stack, failed.taskId), ['CONFLICT'], 'J5: a failure is a person’s to retry');
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 }, 'once');

  const [next] = await claimJobs(stack, w);
  assert.ok(next, 'staging works again');
  await reportJob(stack, w, next, STAGED);
  const fresh = await stagedTask(stack, w, 'finished after the reopen');
  assert.deepEqual(await stateOf(stack, fresh.taskId), ['QUEUED']);
  // And DONE again ends it again.
  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.DONE } as never);
  assert.deepEqual(await heldSlots(stack, w), []);
});

test('reopened: work that reached main by hand while its staging was owed is not staged again', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'reopen-on-main');
  const byHand = await stagedTask(stack, w, 'merged by hand');
  const owed = await stagedTask(stack, w, 'not on main');
  await stack.db.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { confirmedAt: null, confirmedByUserId: null } });
  await receipt(stack, w, byHand.sessionId, 'main');
  await stack.db.projectLandingPolicy.updateMany({ where: { projectId: w.projectId }, data: { confirmedAt: new Date(), confirmedByUserId: w.ownerId } });
  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.DONE } as never);
  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 1 });
  assert.deepEqual(await stateOf(stack, byHand.taskId), ['CANCELLED']);
  assert.deepEqual(await stateOf(stack, owed.taskId), ['CANCELLED', 'QUEUED'], 'CONTROL: work not on main is');
});

test('a refused generation opens no landing', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'refused-landing');
  await leftDone(stack, w);
  const task = await codeTask(stack, w, 'refused');
  assert.equal((await finishTask(stack, w, task)).enqueued, false);
  assert.deepEqual(await stateOf(stack, task.taskId), ['CANCELLED'], 'CONTROL: the refusal is recorded');
  assert.equal(await stack.db.projectLanding.count({ where: { taskId: task.taskId, settledAt: null } }), 0);
});

test('a line-sync item another project’s job waits for stays until nothing does', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'shared-done');
  await stagedTask(stack, w, 'conflicts');
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, MAIN_SYNC_CONFLICT);
  const other = await stagingWorld(stack, 'shared-open');
  const waiting = await stagedTask(stack, other, 'waits on the same branch');
  const [held] = await stageJobs(stack, waiting.taskId);
  const [line] = await stack.db.projectIntegrationJob.findMany({ where: { id: job!.jobId }, select: { serialKey: true } });
  await stack.db.projectIntegrationJob.update({ where: { id: held!.id }, data: { serialKey: line!.serialKey } });

  await stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.DONE } as never);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual(await heldSlots(stack, w), [], 'its own staging ended');
  assert.deepEqual((await syncItems(stack, w.projectId)).map((item) => item.state), ['OPEN']);
  await stack.projects.update(other.ownerId, other.projectId, { status: ProjectStatus.DONE } as never);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual((await syncItems(stack, w.projectId)).map((item) => item.state), ['SUPERSEDED']);
});
