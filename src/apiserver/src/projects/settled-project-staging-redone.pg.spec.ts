/**
 * Work that landed on main once and was then redone, and its project's DONE. The first landing's receipt says nothing
 * about the commit the task delivers after it is reopened, so that commit is staged and carried to main as any other
 * (`taskOnMainSql`), until a receipt of its own says it is there.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging-redone.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { ProjectStatus, TaskStatus } from '@prisma/client';

import {
  claimJobs, conflictedCandidate, connectStaging, endingOf, finishFix, finishTask, nextSha, projectStatus,
  receiptOnMain, reportJob, STAGED, stagedTask, stageJobs, stagingWorld,
  type StagedTask, type StagingStack, type StagingWorld,
} from '../test-support/settled-staging-world';
import { storeDerivedProjectStatus } from './project-done-derived';
import { runSettledStagingPass } from './settled-project-staging';

const URL = process.env.COORDINATOR_PG_URL;
const options = { skip: !URL, timeout: 300_000 };

let connected: Promise<StagingStack> | undefined;
const stackOf = () => (connected ??= connectStaging(URL!));
after(async () => { if (connected) await (await connected).db.$disconnect(); });

const NOT_KNOWN_ON_MAIN = /Orbit has no record that this task's work reached main/;

const makeDone = async (stack: StagingStack, w: StagingWorld) => {
  await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
  assert.equal(await projectStatus(stack, w), 'DONE');
};
const reopen = (stack: StagingStack, w: StagingWorld) =>
  stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);
const lastJob = async (stack: StagingStack, task: StagedTask) => (await stageJobs(stack, task.taskId)).at(-1)!;

async function stageNext(stack: StagingStack, w: StagingWorld): Promise<void> {
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, STAGED);
}

/** A task staged and landed on main, then sent back: it is OPEN, and its next DONE delivers another commit. */
async function sentBack(
  stack: StagingStack, label: string, line?: 'MAIN',
): Promise<{ w: StagingWorld; task: StagedTask; landedSha: string }> {
  const w = await stagingWorld(stack, label, line);
  const task = await stagedTask(stack, w, `${label} work`);
  await stageNext(stack, w);
  const landedSha = nextSha();
  await receiptOnMain(stack, w, task.sessionId, landedSha);
  await stack.tasks.update(w.ownerId, task.taskId, { status: TaskStatus.OPEN } as never);
  return { w, task, landedSha };
}

/** The redone task's staging ended with the project, not said to be on main, and a reopen stages it, once. */
async function assertStagedAfterReopen(stack: StagingStack, w: StagingWorld, task: StagedTask): Promise<void> {
  const ended = await lastJob(stack, task);
  assert.equal(ended.state, 'CANCELLED');
  assert.match((await endingOf(stack, ended.id))?.reason ?? '', NOT_KNOWN_ON_MAIN);
  await reopen(stack, w);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 1 });
  assert.equal((await lastJob(stack, task)).state, 'QUEUED');
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
}

test('on a line that is main, the fix of a redone task’s failed candidate stays, lands, and makes the next one', options, async () => {
  const stack = await stackOf();
  const { w, task } = await sentBack(stack, 'redone-main', 'MAIN');
  await finishTask(stack, w, task);
  await stageNext(stack, w);
  const itemId = await conflictedCandidate(stack, w, task);
  await finishFix(stack, w, task);
  await makeDone(stack, w);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
  const fix = await lastJob(stack, task);
  assert.equal(fix.state, 'QUEUED');
  assert.equal(await endingOf(stack, fix.id), null);
  assert.equal((await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } })).state, 'OPEN');
  await stageNext(stack, w);
  const candidates = await stack.db.projectLandingCandidate.findMany({
    where: { projectId: w.projectId }, orderBy: { createdAt: 'asc' }, select: { state: true },
  });
  assert.deepEqual(candidates.map((row) => row.state), ['CONFLICT', 'PREPARING'], 'one next candidate');
  const item = await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } });
  assert.deepEqual([item.state, item.resolution, item.resolvedByJobId], ['RESOLVED', 'HANDLED', fix.id]);
});

test('on a line that is main, the same fix finished after the DONE is staged, not refused as landed', options, async () => {
  const stack = await stackOf();
  const { w, task } = await sentBack(stack, 'redone-main-late', 'MAIN');
  await finishTask(stack, w, task);
  await stageNext(stack, w);
  const itemId = await conflictedCandidate(stack, w, task);
  await makeDone(stack, w);
  await finishFix(stack, w, task);
  assert.equal((await lastJob(stack, task)).state, 'QUEUED');
  assert.equal((await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: itemId } })).state, 'OPEN');
});

test('a redone task whose staging was queued at the DONE is staged again after a reopen', options, async () => {
  const stack = await stackOf();
  const { w, task } = await sentBack(stack, 'redone-queued');
  await finishTask(stack, w, task);
  await makeDone(stack, w);
  await runSettledStagingPass(stack.prisma);
  await assertStagedAfterReopen(stack, w, task);
});

test('a redone task that finished after the DONE is staged after a reopen', options, async () => {
  const stack = await stackOf();
  const { w, task } = await sentBack(stack, 'redone-late');
  await makeDone(stack, w);
  const queued = await finishTask(stack, w, task);
  assert.equal(!queued.enqueued && queued.reason, 'PROJECT_DONE', 'CONTROL: its staging was refused');
  await assertStagedAfterReopen(stack, w, task);
});

test('a landing of the first delivery recorded only after the task was sent back is not the second one’s', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'redone-crossed');
  const task = await stagedTask(stack, w, 'redone-crossed work');
  await stageNext(stack, w);
  await stack.tasks.update(w.ownerId, task.taskId, { status: TaskStatus.OPEN } as never);
  // A candidate made before the task was sent back lands after it, and names the commit that was staged then.
  await receiptOnMain(stack, w, task.sessionId, STAGED.sourceSha!);
  await finishTask(stack, w, task);
  await makeDone(stack, w);
  await runSettledStagingPass(stack.prisma);
  await assertStagedAfterReopen(stack, w, task);
});

test('a redone task whose second delivery is on main, by its commit, by hand or unchanged, is not staged again', options, async () => {
  const stack = await stackOf();
  for (const how of ['by its commit', 'by hand', 'unchanged'] as const) {
    const { w, task, landedSha } = await sentBack(stack, `redone-landed-${how.replaceAll(' ', '-')}`);
    const deliveredSha = how === 'unchanged' ? landedSha : nextSha();
    await finishTask(stack, w, task, deliveredSha);
    if (how !== 'unchanged') await receiptOnMain(stack, w, task.sessionId, how === 'by its commit' ? deliveredSha : undefined);
    await makeDone(stack, w);
    await runSettledStagingPass(stack.prisma);
    const ended = await lastJob(stack, task);
    assert.equal(ended.state, 'CANCELLED', how);
    assert.match((await endingOf(stack, ended.id))?.reason ?? '', /This task's work is on main\.$/, how);
    await reopen(stack, w);
    assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 }, how);
  }
});
