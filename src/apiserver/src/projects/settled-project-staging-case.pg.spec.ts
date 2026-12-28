/**
 * A finished project whose staging never ended (the session list read "Staging · blocked by merge conflict" for days):
 * its branch cannot take main, so the staging of a finished task waits behind the line-sync item, and once the project
 * is DONE nobody can clear either. A sync task is refused, and closing the item queued the same conflict again.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging-case.pg.spec.ts
 *
 * Uses only doors that existed before the fix, so it runs, and fails, on the code before it.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import {
  claimJobs, codeTask, connectStaging, endingOf, finishTask, heldSlots, MAIN_SYNC_CONFLICT, projectStatus, reportJob,
  stagedTask, stageJobs, stagingWorld, syncItems,
} from '../test-support/settled-staging-world';
import { storeDerivedProjectStatus } from './project-done-derived';
import { readProjectListBindings } from './project-integration-line';
import { readTaskIntegrationViews } from './project-task-integration';

const URL = process.env.COORDINATOR_PG_URL;
const skip = !URL;

test('a project becomes DONE while a staging job waits on its line-sync item: both end, and nothing retries',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connectStaging(URL!);
    try {
      const w = await stagingWorld(stack, 'settled-case');
      const x = await stagedTask(stack, w, 'Sync the ledger');
      // As recorded, the task was filed to fix the item of a landing candidate that failed, and that item is OPEN.
      const fixed = await stack.db.projectOpenItem.create({ data: {
        projectId: w.projectId, ownerId: w.ownerId, kind: 'INTEGRATION_CONFLICT', assignee: 'COORDINATOR',
        assigneeReason: 'DEFAULT', dedupeKey: `IE:candidate:${randomUUID()}:CONFLICT`, title: 'A candidate conflicted',
        payload: { candidateId: randomUUID() }, waitingSince: new Date(), assignedAt: new Date(),
      } });
      await stack.db.task.update({ where: { id: x.taskId }, data: { fixesOpenItemId: fixed.id } });
      const [first] = await claimJobs(stack, w);
      assert.ok(first);
      await reportJob(stack, w, first, MAIN_SYNC_CONFLICT);
      const [item] = await syncItems(stack, w.projectId);
      assert.equal(item?.state, 'OPEN', 'CONTROL: the conflict opened the line-sync item');
      assert.deepEqual((await stageJobs(stack, x.taskId)).map((job) => job.state), ['CONFLICT', 'QUEUED'],
        'CONTROL: the next generation waits behind it');
      const view = (await readTaskIntegrationViews(stack.prisma, w.ownerId, w.projectId, [x.taskId])).get(x.taskId);
      assert.equal(view?.state, 'QUEUED');

      await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
      assert.equal(await projectStatus(stack, w), 'DONE');

      const held = (await stageJobs(stack, x.taskId))[1]!;
      assert.equal(held.state, 'CANCELLED', 'the waiting job ended with the project');
      assert.ok(held.finishedAt);
      const ending = await endingOf(stack, held.id);
      assert.equal(ending?.kind, 'CANCELLED');
      assert.equal(ending?.actorType, 'PLATFORM');
      assert.match(ending?.reason ?? '', /project is done/i);
      const [ended] = await syncItems(stack, w.projectId);
      assert.notEqual(ended!.state, 'OPEN', 'the item only that job waited for ended too');
      assert.equal(ended!.resolvedBy, 'PLATFORM');
      assert.match(ended!.resolutionNote ?? '', /project is done/i);

      assert.equal((await readProjectListBindings(stack.prisma, [w.projectId])).get(w.projectId)?.integration?.activeJobCount, 0,
        'the session list draws no landing');
      assert.deepEqual(await stack.db.projectOpenItem.findUniqueOrThrow({ where: { id: fixed.id } }), fixed,
        'the item the task was filed to fix is left as it is');

      // Before the fix, closing the item released the job into the same conflict.
      await stack.openItems.resolveOpenItem(w.ownerId, w.projectId, item!.id, { note: 'close it' },
        { kind: 'SESSION', sessionId: w.coordinatorSessionId }).catch(() => undefined);
      assert.deepEqual(await claimJobs(stack, w), [], 'nothing is left to run');
      assert.deepEqual(await heldSlots(stack, w), []);
      assert.equal((await syncItems(stack, w.projectId)).length, 1, 'no second item');
    } finally {
      await stack.db.$disconnect();
    }
  });

test('the recorded order: the project is already DONE when a staging job meets the conflict, and nothing is queued again',
  { skip, timeout: 300_000 }, async () => {
    const stack = await connectStaging(URL!);
    try {
      const w = await stagingWorld(stack, 'settled-late');
      const x = await stagedTask(stack, w, 'Sync the ledger late');
      const [running] = await claimJobs(stack, w);
      assert.ok(running);
      await storeDerivedProjectStatus(stack.prisma, w.ownerId, w.projectId);
      assert.equal(await projectStatus(stack, w), 'DONE');
      await reportJob(stack, w, running, MAIN_SYNC_CONFLICT);
      assert.deepEqual(await heldSlots(stack, w), [], 'no held generation, and the claim is over');
      assert.deepEqual((await syncItems(stack, w.projectId)).filter((row) => row.state === 'OPEN'), []);

      const y = await codeTask(stack, w, 'Finished after the project');
      const queued = await finishTask(stack, w, y);
      assert.equal(queued.enqueued, false, 'a task finished in a DONE project queues no staging');
      assert.deepEqual(await heldSlots(stack, w), []);
      assert.equal((await stack.db.task.findUniqueOrThrow({ where: { id: x.taskId } })).status, 'DONE');
    } finally {
      await stack.db.$disconnect();
    }
  });
