/**
 * Whether the commit a task delivers now is known to be on main (`onMainSql`), one fact per clause of the rule. What a
 * project's DONE and its reopening do with the answer is `settled-project-staging*.pg.spec.ts`.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-staging-scope.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { TaskStatus } from '@prisma/client';

import { MergeReceiptService } from '../sessions/merge-receipt.service';
import {
  claimJobs, codeTask, conflictedCandidate, connectStaging, finishFix, finishTask, landCandidate, nextSha,
  receiptOnMain, reportJob, STAGED, stageCommit, stagedTask, stagingWorld, submitAgain,
  type StagedTask, type StagingStack, type StagingWorld,
} from '../test-support/settled-staging-world';
import { taskOnMain } from './settled-staging-scope';

const URL = process.env.COORDINATOR_PG_URL;
const options = { skip: !URL, timeout: 300_000 };

let connected: Promise<StagingStack> | undefined;
const stackOf = () => (connected ??= connectStaging(URL!));
after(async () => { if (connected) await (await connected).db.$disconnect(); });

/** Asked in a session of each time zone: a receipt's time carries none, and the delivery's does. */
async function onMain(stack: StagingStack, task: StagedTask): Promise<boolean> {
  const answers = await Promise.all(['UTC', 'Asia/Shanghai', 'America/New_York'].map((zone) =>
    stack.db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL TIME ZONE '${zone}'`);
      return taskOnMain(tx, task.taskId);
    })));
  assert.equal(new Set(answers).size, 1, 'the same in every time zone');
  return answers[0]!;
}

interface Staged { stack: StagingStack; w: StagingWorld; task: StagedTask; first: { sourceSha: string; landedSha: string } }

/** A task whose first delivery is staged. */
async function firstStaged(label: string, line?: 'MAIN'): Promise<Staged> {
  const stack = await stackOf();
  const w = await stagingWorld(stack, label, line);
  const task = await stagedTask(stack, w, `${label} work`);
  return { stack, w, task, first: await stageCommit(stack, w) };
}

const sendBack = ({ stack, w, task }: Pick<Staged, 'stack' | 'w' | 'task'>) =>
  stack.tasks.update(w.ownerId, task.taskId, { status: TaskStatus.OPEN } as never);

/** The same, sent back and delivered again as another commit, which is queued to stage. */
async function redelivered(label: string, line?: 'MAIN'): Promise<Staged & { deliveredSha: string }> {
  const staged = await firstStaged(label, line);
  await sendBack(staged);
  const deliveredSha = nextSha();
  await finishTask(staged.stack, staged.w, staged.task, deliveredSha);
  return { ...staged, deliveredSha };
}

test('a task that delivered once: any merge of it by hand counts, whatever it names and whenever it was recorded', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'once');
  // Another task of the project, reopened and staged, is no fact about this one.
  const other = await stagedTask(stack, w, 'once other');
  await stageCommit(stack, w);
  await sendBack({ stack, w, task: other });
  const before = await codeTask(stack, w, 'merged before it was done');
  await stack.db.taskProgress.create({ data: { taskId: before.taskId, revision: 0 } });
  await receiptOnMain(stack, w, before.sessionId);
  await finishTask(stack, w, before);
  assert.equal(await onMain(stack, before), true, 'a squash its author recorded, then the DONE');
  const later = await stagedTask(stack, w, 'merged after it was done');
  assert.equal(await onMain(stack, later), false, 'CONTROL: nothing says so yet');
  await receiptOnMain(stack, w, later.sessionId);
  assert.equal(await onMain(stack, later), true, 'the same recorded after it');
});

test('a receipt that names the delivered commit counts, recorded before the delivery too', options, async () => {
  const r = await firstStaged('named');
  await sendBack(r);
  const deliveredSha = nextSha();
  await receiptOnMain(r.stack, r.w, r.task.sessionId, deliveredSha);
  await finishTask(r.stack, r.w, r.task, deliveredSha);
  assert.equal(await onMain(r.stack, r.task), true);
});

test('an unchanged second delivery counts by a landing that names what staging the first one made', options, async () => {
  const r = await firstStaged('unchanged', 'MAIN');
  await landCandidate(r.stack, r.w, await submitAgain(r.stack, r.w, r.task));
  const named = await r.stack.db.sessionMergeReceipt.findFirstOrThrow({ where: { taskId: r.task.taskId }, select: { sourceSha: true } });
  assert.equal(named.sourceSha, r.first.landedSha, 'CONTROL: the landing names the staged commit, not the delivered one');
  await sendBack(r);
  await finishTask(r.stack, r.w, r.task, r.first.sourceSha);
  assert.equal(await onMain(r.stack, r.task), true);
});

test('a merge by hand recorded after a second delivery counts, after a reopen and after a fix', options, async () => {
  const redone = await redelivered('hand-after-reopen');
  await receiptOnMain(redone.stack, redone.w, redone.task.sessionId);
  assert.equal(await onMain(redone.stack, redone.task), true, 'after a reopen');
  const fixed = await firstStaged('hand-after-fix');
  await conflictedCandidate(fixed.stack, fixed.w, fixed.task);
  await finishFix(fixed.stack, fixed.w, fixed.task);
  await receiptOnMain(fixed.stack, fixed.w, fixed.task.sessionId);
  assert.equal(await onMain(fixed.stack, fixed.task), true, 'after a fix');
});

test('one that names the project branch as another task left it counts only if that was after the delivery', options, async () => {
  for (const when of ['before', 'after'] as const) {
    const r = await firstStaged(`tip-${when}`);
    await sendBack(r);
    const other = await codeTask(r.stack, r.w, `tip-${when} other`);
    if (when === 'after') await finishTask(r.stack, r.w, r.task);
    await finishTask(r.stack, r.w, other);
    if (when === 'after') await stageCommit(r.stack, r.w);
    const tip = await stageCommit(r.stack, r.w);
    if (when === 'before') await finishTask(r.stack, r.w, r.task);
    await receiptOnMain(r.stack, r.w, r.task.sessionId, tip.landedSha);
    assert.equal(await onMain(r.stack, r.task), when === 'after', when);
  }
});

test('a merge by hand of a first delivery that no job staged is not the second one’s', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'jobless');
  const task = await codeTask(stack, w, 'jobless work');
  await stack.db.task.update({ where: { id: task.taskId }, data: { status: 'DONE' } });
  await receiptOnMain(stack, w, task.sessionId);
  await sendBack({ stack, w, task });
  await finishTask(stack, w, task);
  assert.equal(await onMain(stack, task), false);
});

test('while a fix is being made, and once it is delivered, a merge by hand recorded before it does not count', options, async () => {
  const r = await firstStaged('hand-during-fix');
  await conflictedCandidate(r.stack, r.w, r.task);
  await receiptOnMain(r.stack, r.w, r.task.sessionId);
  assert.equal(await onMain(r.stack, r.task), false, 'the task delivers nothing yet');
  await finishFix(r.stack, r.w, r.task);
  assert.equal(await onMain(r.stack, r.task), false, 'the fix is another commit');
});

test('one recorded after a second delivery that names the first one’s commit, or its staged one, does not count', options, async () => {
  for (const names of ['sourceSha', 'landedSha'] as const) {
    const r = await redelivered(`hand-older-${names.toLowerCase()}`);
    await receiptOnMain(r.stack, r.w, r.task.sessionId, r.first[names]);
    assert.equal(await onMain(r.stack, r.task), false, names);
  }
});

test('nor when the staging of that commit ended only after the second delivery', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'older-ends-late');
  const task = await stagedTask(stack, w, 'older-ends-late work');
  const [running] = await claimJobs(stack, w);
  await sendBack({ stack, w, task });
  await finishTask(stack, w, task);
  await reportJob(stack, w, running!, { ...STAGED, sourceSha: running!.sourceSha, testedSha: '7'.repeat(40), landedSha: '7'.repeat(40) });
  await receiptOnMain(stack, w, task.sessionId, running!.sourceSha!);
  assert.equal(await onMain(stack, task), false);
});

test('a landing of Orbit’s own after a second delivery counts only by a name', options, async () => {
  for (const named of [false, true]) {
    const r = await redelivered(`orbit-${named}`, 'MAIN');
    await r.stack.db.$transaction((tx) => MergeReceiptService.fromIntegrationJob(tx, {
      ownerId: r.w.ownerId, sessionId: r.task.sessionId, taskId: r.task.taskId, projectId: r.w.projectId, jobId: r.w.projectId,
      state: 'LANDED', sourceBranch: r.task.branch, targetBranch: 'main', sourceSha: named ? r.deliveredSha : nextSha(),
      targetShaBefore: nextSha(), landedSha: nextSha(), rebaseBaseSha: null, testedTreeSha: null, landedTreeSha: null, mainSyncSha: null,
    }));
    assert.equal(await onMain(r.stack, r.task), named);
  }
});

test('the first delivery’s landing on main counts for nothing beside the second one’s on the project branch', options, async () => {
  const r = await redelivered('branch-only');
  await stageCommit(r.stack, r.w);
  await receiptOnMain(r.stack, r.w, r.task.sessionId, r.first.sourceSha);
  assert.equal(await onMain(r.stack, r.task), false);
});

test('neither another task’s landing nor a merge that failed counts beside it', options, async () => {
  for (const what of ['another task', 'a conflict'] as const) {
    const r = await redelivered(what.replace(' ', '-'), 'MAIN');
    await receiptOnMain(r.stack, r.w, r.task.sessionId, r.first.landedSha);
    if (what === 'another task') {
      await receiptOnMain(r.stack, r.w, (await codeTask(r.stack, r.w, 'another task')).sessionId);
    } else {
      await r.stack.receipts.record(r.w.ownerId, r.task.sessionId, {
        result: 'CONFLICT', sourceSha: r.deliveredSha, targetBranch: 'main', conflicts: ['docs/ledger.txt'],
      }, 'AGENT');
    }
    assert.equal(await onMain(r.stack, r.task), false, what);
  }
});

test('a merge by hand counts for nothing once the task is staged on the project branch after it, as its page says', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'staged-after');
  const task = await stagedTask(stack, w, 'staged-after work');
  await receiptOnMain(stack, w, task.sessionId);
  assert.equal(await onMain(stack, task), true);
  await stageCommit(stack, w);
  assert.equal(await onMain(stack, task), false);
});
