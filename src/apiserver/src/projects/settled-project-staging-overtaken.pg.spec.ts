/**
 * A landing of an OLDER commit, and the fix that replaces it. A task's candidate conflicts and its author starts the
 * fix; the staged commit is submitted again meanwhile, and lands. What reached main is not what the author is fixing,
 * so the fix is carried to main as if nothing had landed, whatever becomes of the project.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging-overtaken.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { ProjectStatus, TaskStatus } from '@prisma/client';

import {
  claimJobs, conflictedCandidate, connectStaging, endingOf, finishFix, finishTask, landCandidate, MAIN_SYNC_CONFLICT,
  nextSha, projectStatus, receiptOnMain, reportJob, stageCommit, stagedTask, stageJobs, stagingWorld, submitAgain,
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

type Line = 'PROJECT_BRANCH' | 'MAIN';
interface Overtaken { w: StagingWorld; task: StagedTask; itemId: string; staleCandidateId: string }

const makeDone = async (stack: StagingStack, w: StagingWorld) => {
  await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
  assert.equal(await projectStatus(stack, w), 'DONE');
};
const reopen = (stack: StagingStack, w: StagingWorld) =>
  stack.projects.update(w.ownerId, w.projectId, { status: ProjectStatus.OPEN } as never);
const itemOf = (stack: StagingStack, id: string) => stack.db.projectOpenItem.findUniqueOrThrow({ where: { id } });
const lastJob = async (stack: StagingStack, task: StagedTask) => (await stageJobs(stack, task.taskId)).at(-1)!;
const candidateStates = async (stack: StagingStack, w: StagingWorld) =>
  (await stack.db.projectLandingCandidate.findMany({
    where: { projectId: w.projectId }, orderBy: { createdAt: 'asc' }, select: { state: true },
  })).map((row) => row.state);
const lineOf = async (stack: StagingStack, w: StagingWorld) =>
  (await readProjectListBindings(stack.prisma, [w.projectId])).get(w.projectId)?.integration;

/** Staged, its candidate in conflict, its author on the fix, and the staged commit submitted again. */
async function overtaken(
  stack: StagingStack, label: string, line: Line, given?: { w: StagingWorld; task: StagedTask },
): Promise<Overtaken> {
  const w = given?.w ?? await stagingWorld(stack, label, line);
  const task = given?.task ?? await stagedTask(stack, w, `${label} work`);
  await stageCommit(stack, w);
  const itemId = await conflictedCandidate(stack, w, task);
  const { deliveredSha } = await stack.db.task.findUniqueOrThrow({ where: { id: task.taskId }, select: { deliveredSha: true } });
  assert.equal(deliveredSha, null, 'CONTROL: the fix has started');
  return { w, task, itemId, staleCandidateId: await submitAgain(stack, w, task) };
}

/** The fix is queued and shown, lands, and makes one next candidate; its item is OPEN until then, never LANDED. */
async function assertFixLandsOnce(stack: StagingStack, { w, task, itemId }: Overtaken): Promise<void> {
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
  const fix = await lastJob(stack, task);
  assert.equal(fix.state, 'QUEUED');
  assert.equal(await endingOf(stack, fix.id), null);
  const waiting = await itemOf(stack, itemId);
  assert.deepEqual([waiting.state, waiting.resolution, waiting.handlingJobId], ['OPEN', null, fix.id]);
  const line = await lineOf(stack, w);
  assert.deepEqual([line?.activeJobCount, line?.inFlight?.kind], [1, 'STAGE_TASK'], 'unlanded work is shown');
  if (await projectStatus(stack, w) === 'DONE') {
    assert.deepEqual(await readClosedProjectsLanding(stack.prisma, w.ownerId), [w.projectId]);
  }
  const before = await candidateStates(stack, w);
  assert.equal((await stageCommit(stack, w)).jobId, fix.id);
  const item = await itemOf(stack, itemId);
  assert.deepEqual([item.state, item.resolution, item.resolvedByJobId], ['RESOLVED', 'HANDLED', fix.id]);
  await runSettledStagingPass(stack.prisma);
  assert.deepEqual(await candidateStates(stack, w), [...before, 'PREPARING'], 'one next candidate');
  assert.equal((await lastJob(stack, task)).id, fix.id, 'staged once');
}

for (const line of ['PROJECT_BRANCH', 'MAIN'] as const) {
  test(`${line}: the old commit lands and the project is DONE with the fix queued: the fix still lands`, options, async () => {
    const stack = await stackOf();
    const o = await overtaken(stack, `overtaken-queued-${line.toLowerCase()}`, line);
    await finishFix(stack, o.w, o.task);
    await landCandidate(stack, o.w, o.staleCandidateId);
    await makeDone(stack, o.w);
    await assertFixLandsOnce(stack, o);
  });

  test(`${line}: the old commit lands and the project is DONE before the fix finishes: the fix still lands`, options, async () => {
    const stack = await stackOf();
    const o = await overtaken(stack, `overtaken-late-${line.toLowerCase()}`, line);
    await landCandidate(stack, o.w, o.staleCandidateId);
    await makeDone(stack, o.w);
    assert.equal((await itemOf(stack, o.itemId)).state, 'OPEN', 'CONTROL: the landing did not answer it');
    await finishFix(stack, o.w, o.task);
    await assertFixLandsOnce(stack, o);
  });

  test(`${line}: the same in a task that was reopened and delivered again`, options, async () => {
    const stack = await stackOf();
    const w = await stagingWorld(stack, `overtaken-redone-${line.toLowerCase()}`, line);
    const task = await stagedTask(stack, w, 'redone work');
    await stageCommit(stack, w);
    await stack.tasks.update(w.ownerId, task.taskId, { status: TaskStatus.OPEN } as never);
    await finishTask(stack, w, task);
    const o = await overtaken(stack, '', line, { w, task });
    await landCandidate(stack, w, o.staleCandidateId);
    await makeDone(stack, w);
    await finishFix(stack, w, task);
    await assertFixLandsOnce(stack, o);
  });

  test(`${line}: the project is reopened after its DONE: the fix lands, once`, options, async () => {
    const stack = await stackOf();
    const o = await overtaken(stack, `overtaken-reopened-${line.toLowerCase()}`, line);
    await landCandidate(stack, o.w, o.staleCandidateId);
    await makeDone(stack, o.w);
    await finishFix(stack, o.w, o.task);
    await reopen(stack, o.w);
    await assertFixLandsOnce(stack, o);
  });
}

test('a fix the DONE project ended, at a main conflict, is staged again after a reopen, once', options, async () => {
  const stack = await stackOf();
  const { w, task, staleCandidateId } = await overtaken(stack, 'overtaken-conflict', 'PROJECT_BRANCH');
  await landCandidate(stack, w, staleCandidateId);
  await makeDone(stack, w);
  await finishFix(stack, w, task);
  const [job] = await claimJobs(stack, w);
  await reportJob(stack, w, job!, { ...MAIN_SYNC_CONFLICT, sourceSha: job!.sourceSha });
  await runSettledStagingPass(stack.prisma);
  const ended = await lastJob(stack, task);
  assert.equal(ended.state, 'CANCELLED');
  assert.match((await endingOf(stack, ended.id))?.reason ?? '', /Orbit has no record that this task's work reached main/);
  await reopen(stack, w);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 1 });
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
  const again = await stageCommit(stack, w);
  assert.equal(again.jobId, (await lastJob(stack, task)).id);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
});

test('a merge by hand recorded while the fix was still being made does not count as the fix', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'overtaken-by-hand');
  const task = await stagedTask(stack, w, 'work merged by hand');
  await stageCommit(stack, w);
  const itemId = await conflictedCandidate(stack, w, task);
  // As in the recorded project: the owner squashed the whole project branch, which held the staged commit.
  await receiptOnMain(stack, w, task.sessionId, nextSha());
  await makeDone(stack, w);
  await finishFix(stack, w, task);
  await assertFixLandsOnce(stack, { w, task, itemId, staleCandidateId: '' });
});
