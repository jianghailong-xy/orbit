/**
 * What the minute's pass over settled staging selects, and how long it may take (`settled-project-staging.ts`).
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/projects/settled-project-staging-pass.pg.spec.ts
 */
import assert from 'node:assert/strict';
import { after, test } from 'node:test';

import { Prisma, ProjectStatus } from '@prisma/client';

import {
  codeTask, connectStaging, finishTask, heldSlots, stagedTask, stageJobs, stagingWorld,
  type StagingStack, type StagingWorld,
} from '../test-support/settled-staging-world';
import { runSettledStagingPass, stagingOwedProjectsSql } from './settled-project-staging';

const URL = process.env.COORDINATOR_PG_URL;
const options = { skip: !URL, timeout: 300_000 };

let connected: Promise<StagingStack> | undefined;
const stackOf = () => (connected ??= connectStaging(URL!));
after(async () => { if (connected) await (await connected).db.$disconnect(); });

const selected = async (stack: StagingStack, sql: Prisma.Sql) =>
  (await stack.db.$queryRaw<Array<{ id: string }>>(sql)).map((row) => row.id);
const write = (stack: StagingStack, w: StagingWorld, status: ProjectStatus) =>
  stack.db.project.update({ where: { id: w.projectId }, data: { status } });

test('a task that cannot be queued is not selected until it can be', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'trash');
  await write(stack, w, 'DONE');
  const task = await codeTask(stack, w, 'its session is in Trash');
  await finishTask(stack, w, task);
  await write(stack, w, 'OPEN');
  assert.deepEqual(await selected(stack, stagingOwedProjectsSql()), [w.projectId], 'CONTROL: owed');
  await stack.db.session.update({ where: { id: task.sessionId }, data: { deletedAt: new Date() } });
  assert.deepEqual(await selected(stack, stagingOwedProjectsSql()), []);
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 0 });
  await stack.db.session.update({ where: { id: task.sessionId }, data: { deletedAt: null } });
  assert.deepEqual(await runSettledStagingPass(stack.prisma), { ended: 0, restaged: 1 }, 'restored, it is staged');
  assert.equal((await stageJobs(stack, task.taskId)).at(-1)!.state, 'QUEUED');
});

test('a pass that meets a held lock answers at its limit, and a later one does the work', options, async () => {
  const stack = await stackOf();
  const w = await stagingWorld(stack, 'limit');
  await stagedTask(stack, w, 'left queued');
  await write(stack, w, 'DONE');
  let took = 0;
  await stack.db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "id" FROM "project_codebase" WHERE "project_id" = ${w.projectId}::uuid FOR UPDATE`;
    const started = Date.now();
    assert.deepEqual(await runSettledStagingPass(stack.prisma, 300), { ended: 0, restaged: 0 });
    took = Date.now() - started;
    assert.deepEqual(await runSettledStagingPass(stack.prisma, 300), { ended: 0, restaged: 0 }, 'one at a time');
  }, { timeout: 20_000 });
  assert.ok(took < 2_000, `answered after ${took}ms`);
  for (let tries = 0; (await heldSlots(stack, w)).length > 0 && tries < 100; tries += 1) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    await runSettledStagingPass(stack.prisma);
  }
  assert.deepEqual(await heldSlots(stack, w), []);
});
