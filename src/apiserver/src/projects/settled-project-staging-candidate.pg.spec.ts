/**
 * The fix of a failed landing candidate, and its project's DONE. The candidate's author fixes the work it could not
 * land, and the relay makes the next candidate when that fix is staged (§8.1 W7). A DONE project ends its staging
 * (`settled-project-staging.ts`), but not this: it carries work to main, so it runs as in an OPEN project until its
 * item closes or the work is on main.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging-candidate.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { ProjectStatus } from '@prisma/client';

import {
  claimJobs, conflictedCandidate, connectStaging, endingOf, finishFix, heldSlots, MAIN_SYNC_CONFLICT, projectStatus,
  receipt, reportJob, STAGED, stagedTask, stageJobs, stagingWorld, syncItems,
  type StagedTask, type StagingStack, type StagingWorld,
} from '../test-support/settled-staging-world';
import { storeDerivedProjectStatus } from './project-done-derived';
import { readProjectListBindings } from './project-integration-line';
import { readClosedProjectsLanding } from './project-list-rollup';
import { runSettledStagingPass } from './settled-project-staging';

const URL = process.env.COORDINATOR_PG_URL;
const options = { skip: !URL, timeout: 300_000 };

let connected: Promise<StagingStack> | undefined;
const stackOf = () => (connected ??= connectStaging(URL!));
after(async () => { if (connected) await (await connected).db.$disconnect(); });

interface Failed { w: StagingWorld; task: StagedTask; itemId: string }

/** A task staged, and its candidate in conflict with main: the author has the item. */
async function failedCandidate(stack: StagingStack, label: string): Promise<Failed> {
  const w = await stagingWorld(stack, label);
  const task = await stagedTask(stack, w, `${label} work`);
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, STAGED);
  return { w, task, itemId: await conflictedCandidate(stack, w, task) };
}

const itemOf = (stack: StagingStack, id: string) => stack.db.projectOpenItem.findUniqueOrThrow({ where: { id } });
const candidatesOf = (stack: StagingStack, w: StagingWorld) => stack.db.projectLandingCandidate.findMany({
  where: { projectId: w.projectId }, orderBy: { createdAt: 'asc' }, select: { state: true, sourceTaskIds: true },
});
const makeDone = async (stack: StagingStack, w: StagingWorld) => {
  await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
  assert.equal(await projectStatus(stack, w), 'DONE');
};
const reopen = (stack: StagingStack, w: StagingWorld) =>
  stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);
const lineOf = async (stack: StagingStack, w: StagingWorld) =>
  (await readProjectListBindings(stack.prisma, [w.projectId])).get(w.projectId)?.integration;

/** The fix is queued and linked; it lands, and the next candidate is made of it, once. */
async function assertFixLandsOnce(stack: StagingStack, { w, task, itemId }: Failed): Promise<void> {
  const fix = (await stageJobs(stack, task.taskId)).at(-1)!;
  assert.equal(fix.state, 'QUEUED', 'the fix waits for a runner');
  assert.equal((await itemOf(stack, itemId)).handlingJobId, fix.id, 'and answers the candidate’s item');
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 }, 'the pass leaves it alone');
  const [job] = await claimJobs(stack, w);
  assert.equal(job?.jobId, fix.id);
  await reportJob(stack, w, job!, STAGED);
  assert.deepEqual(await candidatesOf(stack, w), [
    { state: 'CONFLICT', sourceTaskIds: [task.taskId] }, { state: 'PREPARING', sourceTaskIds: [task.taskId] },
  ], 'one next candidate');
  const item = await itemOf(stack, itemId);
  assert.deepEqual([item.state, item.resolution, item.resolvedByJobId], ['RESOLVED', 'HANDLED', fix.id]);
  await runSettledStagingPass(stack.prisma);
  assert.equal((await candidatesOf(stack, w)).length, 2);
  assert.deepEqual((await stageJobs(stack, task.taskId)).map((row) => row.state), ['LANDED', 'LANDED'], 'staged once');
}

test('DONE with the fix queued: it stays, is shown, lands, and makes the next candidate', options, async () => {
  const stack = await stackOf();
  const failed = await failedCandidate(stack, 'fix-queued');
  await finishFix(stack, failed.w, failed.task);
  await makeDone(stack, failed.w);
  const line = await lineOf(stack, failed.w);
  assert.equal(line?.activeJobCount, 1, 'work on its way to main is not hidden');
  assert.equal(line?.inFlight?.kind, 'STAGE_TASK');
  assert.deepEqual(await readClosedProjectsLanding(stack.prisma, failed.w.ownerId), [failed.w.projectId]);
  await assertFixLandsOnce(stack, failed);
});

test('DONE with the fix running: it is not asked to stop', options, async () => {
  const stack = await stackOf();
  const { w, task, itemId } = await failedCandidate(stack, 'fix-running');
  await finishFix(stack, w, task);
  const [job] = await claimJobs(stack, w);
  await makeDone(stack, w);
  await runSettledStagingPass(stack.prisma);
  assert.equal((await stageJobs(stack, task.taskId)).at(-1)!.cancelRequestedAt, null);
  await reportJob(stack, w, job!, STAGED);
  assert.equal((await candidatesOf(stack, w)).length, 2);
  assert.equal((await itemOf(stack, itemId)).resolution, 'HANDLED');
});

test('DONE before the fix finishes: it is queued then, lands, and makes the next candidate', options, async () => {
  const stack = await stackOf();
  const failed = await failedCandidate(stack, 'fix-late');
  await makeDone(stack, failed.w);
  await finishFix(stack, failed.w, failed.task);
  await assertFixLandsOnce(stack, failed);
});

test('DONE, then reopened: the same fix lands, nothing is staged twice, and one candidate is made', options, async () => {
  const stack = await stackOf();
  const failed = await failedCandidate(stack, 'fix-reopened');
  await finishFix(stack, failed.w, failed.task);
  await makeDone(stack, failed.w);
  await reopen(stack, failed.w);
  await assertFixLandsOnce(stack, failed);
});

test('a fix whose work is on main ends with the project, queued or refused, and its item ends with it', options, async () => {
  const stack = await stackOf();
  for (const when of ['queued', 'refused'] as const) {
    const { w, task, itemId } = await failedCandidate(stack, `fix-on-main-${when}`);
    if (when === 'queued') await finishFix(stack, w, task);
    const sealed = { where: { projectId: w.projectId } };
    await stack.db.projectLandingPolicy.updateMany({ ...sealed, data: { confirmedAt: null, confirmedByUserId: null } });
    await receipt(stack, w, task.sessionId, 'main');
    await stack.db.projectLandingPolicy.updateMany({ ...sealed, data: { confirmedAt: new Date(), confirmedByUserId: w.ownerId } });
    await makeDone(stack, w);
    if (when === 'refused') await finishFix(stack, w, task);
    const last = (await stageJobs(stack, task.taskId)).at(-1)!;
    assert.equal(last.state, 'CANCELLED', when);
    assert.match((await endingOf(stack, last.id))?.reason ?? '', /This task's work is on main\.$/, when);
    const item = await itemOf(stack, itemId);
    assert.deepEqual([item.state, item.resolution, item.resolvedBy], ['RESOLVED', 'LANDED', 'PLATFORM'], when);
    assert.match(item.resolutionNote ?? '', /is on main/, when);
    await reopen(stack, w);
    assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 }, `${when}: nothing to stage`);
    assert.equal((await candidatesOf(stack, w)).length, 1, when);
  }
});

test('the recorded case: a fix in a DONE project meets a main conflict, and is neither held nor shown', options, async () => {
  const stack = await stackOf();
  const { w, task, itemId } = await failedCandidate(stack, 'fix-conflict');
  await makeDone(stack, w);
  await finishFix(stack, w, task);
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, MAIN_SYNC_CONFLICT);
  // The conflict takes the candidate's item over, as in any project, so what would wait behind it answers no candidate.
  assert.equal((await itemOf(stack, itemId)).state, 'SUPERSEDED');
  assert.deepEqual((await stageJobs(stack, task.taskId)).map((row) => row.state), ['LANDED', 'CONFLICT', 'CANCELLED']);
  assert.deepEqual(await heldSlots(stack, w), []);
  assert.equal((await lineOf(stack, w))?.activeJobCount, 0);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual((await syncItems(stack, w.projectId)).map((row) => row.state), ['SUPERSEDED']);
  await reopen(stack, w);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 1 }, 'a reopen stages it again');
});

test('a fix that waits behind a main conflict keeps its place and the conflict’s item; other staging ends', options, async () => {
  const stack = await stackOf();
  const { w, task } = await failedCandidate(stack, 'fix-waits');
  const other = await stagedTask(stack, w, 'meets the conflict');
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, MAIN_SYNC_CONFLICT);
  await finishFix(stack, w, task);
  assert.equal((await heldSlots(stack, w)).length, 2, 'CONTROL: both wait');
  await makeDone(stack, w);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual((await stageJobs(stack, other.taskId)).map((row) => row.state), ['CONFLICT', 'CANCELLED']);
  assert.deepEqual((await stageJobs(stack, task.taskId)).map((row) => row.state), ['LANDED', 'QUEUED']);
  assert.deepEqual((await syncItems(stack, w.projectId)).map((row) => row.state), ['OPEN']);
  const line = await lineOf(stack, w);
  assert.deepEqual([line?.activeJobCount, line?.inFlight?.blockingReason?.code], [1, 'WAITING_MAIN_SYNC']);
});
