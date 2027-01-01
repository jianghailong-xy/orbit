/**
 * scripts/task-list-migration.sql, run as it ships against real PostgreSQL: what moving a list into labels and its
 * project changes, and what it must leave alone (docs/task-list-removal-design.md §4).
 *
 * Destructive: it empties the database's visible task lists, so it runs only against a disposable server.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';

import { PrismaPg } from '@prisma/adapter-pg';
import { CreatorType, Prisma, PrismaClient, TaskCompletionCriterion, TaskStatus } from '@prisma/client';
import { Client } from 'pg';

const URL = process.env.COORDINATOR_PG_URL;
const BATCH = readFileSync(resolve(process.cwd(), '../../scripts/task-list-migration.sql'), 'utf8');
const LONG_AGO = new Date('2026-01-02T03:04:05.000Z');

async function world(run: (w: { db: PrismaClient; ownerId: string; migrate: () => Promise<string[]> }) => Promise<void>) {
  const db = new PrismaClient({ adapter: new PrismaPg(URL!) });
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  try {
    await db.task.updateMany({ data: { listId: null } });
    await db.taskList.deleteMany({});
    const ownerId = randomUUID();
    await db.user.create({ data: { id: ownerId, email: `${ownerId}@lists.invalid`, name: 'Lists', passwordHash: 'x' } });
    await run({
      db,
      ownerId,
      migrate: async () => {
        const said: string[] = [];
        while (said.at(-1) !== 'done') {
          assert.ok(said.length < 20, `never done: ${said.join(' | ')}`);
          const results = await sql.query(BATCH).catch(async (e) => { await sql.query('ROLLBACK'); throw e; });
          const rows = (results as unknown as Array<{ rows: Array<{ result?: string }> }>).flatMap((r) => r.rows);
          said.push(rows.find((r) => r.result)!.result!);
        }
        return said;
      },
    });
  } finally {
    await sql.end();
    await db.$disconnect();
  }
}

function tasks(ownerId: string, listId: string, n: number, more: Partial<Prisma.TaskCreateManyInput> = {}) {
  return Array.from({ length: n }, (_, i): Prisma.TaskCreateManyInput => ({
    ownerId, listId, title: `task ${i}`, creatorType: CreatorType.USER, creatorId: ownerId, updatedAt: LONG_AGO,
    completionCriterion: TaskCompletionCriterion.EVIDENCE_JUDGMENT, ...more,
  }));
}

test('a list becomes a label and its project takes its instructions and cap', { skip: !URL }, () => world(async ({ db, ownerId, migrate }) => {
  const project = await db.project.create({ data: { ownerId, title: 'P', instructions: 'Project rules.', maxConcurrentTasks: 3 } });
  const other = await db.project.create({ data: { ownerId, title: 'Q', maxConcurrentTasks: 2 } });
  const paused = await db.taskList.create({ data: { ownerId, title: ' Download ', instructions: 'Check the disk.', paused: true, maxConcurrent: 1 } });
  const open = await db.taskList.create({ data: { ownerId, title: 'x'.repeat(70), instructions: 'Merge.', maxConcurrent: 5 } });
  const finished = await db.taskList.create({ data: { ownerId, title: 'Finished', instructions: 'Nobody needs this.', maxConcurrent: 1 } });
  await db.taskList.create({ data: { ownerId, title: 'Empty' } });
  const hidden = await db.taskList.create({ data: { ownerId, title: 'Wiki maintenance', hidden: true } });
  // More than two batches of one list, so its instructions are asked for three times and must be given once.
  await db.task.createMany({ data: [
    ...tasks(ownerId, paused.id, 1_100, { projectId: project.id, autoRunWhenReady: true, dispatchHold: true, labels: ['a'] }),
    ...tasks(ownerId, paused.id, 1, { projectId: project.id, autoRunWhenReady: true, labels: ['Download'] }),
    ...tasks(ownerId, open.id, 2, { projectId: project.id, autoRunWhenReady: true }),
    ...tasks(ownerId, open.id, 1, { projectId: other.id, autoRunWhenReady: true, dispatchHold: true }),
    ...tasks(ownerId, finished.id, 3, { status: TaskStatus.DONE }),
    ...tasks(ownerId, hidden.id, 1, { status: TaskStatus.DONE }),
  ] });
  const loose = await db.task.create({ data: { ownerId, title: 'loose', creatorType: CreatorType.USER, creatorId: ownerId, completionCriterion: TaskCompletionCriterion.EVIDENCE_JUDGMENT, autoRunWhenReady: true } });
  const before = await db.task.groupBy({ by: ['status', 'projectId'], where: { ownerId }, _count: true, orderBy: [{ status: 'asc' }, { projectId: 'asc' }] });

  const said = await migrate();

  assert.equal(said[0], `list ${paused.id}: 500 tasks moved, 500 stopped running on their own`);
  assert.equal(said[2], `list ${paused.id}: 101 tasks moved, 101 stopped running on their own, list deleted`);
  assert.deepEqual((await db.taskList.findMany()).map((l) => l.id), [hidden.id]);
  assert.equal(await db.task.count({ where: { listId: { not: null } } }), 1, 'only the wiki\'s own list keeps its task');

  const label = 'x'.repeat(64);
  const rows = await db.task.findMany({ where: { ownerId, id: { not: loose.id }, listId: null } });
  const by = (l: string) => rows.filter((t) => t.labels.includes(l));
  assert.equal(by('Download').length, 1_101);
  assert.ok(by('Download').every((t) => !t.autoRunWhenReady && !t.dispatchHold), 'a paused list\'s tasks wait for a person');
  assert.deepEqual([...new Set(by('Download').map((t) => t.labels.join()))].sort(), ['Download', 'a,Download']);
  assert.deepEqual(by(label).map((t) => t.autoRunWhenReady).sort(), [false, true, true], 'only the held one stops');
  assert.ok(by(label).every((t) => !t.dispatchHold));
  assert.equal(by('Finished').length, 3);
  assert.ok(rows.every((t) => t.updatedAt.getTime() === LONG_AGO.getTime()), 'moving is not the task doing something');
  assert.ok((await db.task.findUniqueOrThrow({ where: { id: loose.id } })).autoRunWhenReady);
  assert.deepEqual(await db.task.groupBy({ by: ['status', 'projectId'], where: { ownerId }, _count: true, orderBy: [{ status: 'asc' }, { projectId: 'asc' }] }), before);

  const p = await db.project.findUniqueOrThrow({ where: { id: project.id } });
  assert.equal(p.instructions, 'Project rules.'
    + '\n\n## Download\n\nFor the tasks labeled "Download":\n\nCheck the disk.'
    + `\n\n## ${label}\n\nFor the tasks labeled "${label}":\n\nMerge.`);
  assert.equal(p.maxConcurrentTasks, 1);
  assert.equal(p.configRevision, project.configRevision + 1n);
  const q = await db.project.findUniqueOrThrow({ where: { id: other.id } });
  assert.equal(q.instructions, `## ${label}\n\nFor the tasks labeled "${label}":\n\nMerge.`);
  assert.equal(q.maxConcurrentTasks, 2, 'a cap above the project\'s own does not raise it');
  assert.equal(q.configRevision, other.configRevision);
}));

test('it refuses, and writes nothing, while a list cannot be moved', { skip: !URL }, () => world(async ({ db, ownerId, migrate }) => {
  const project = await db.project.create({ data: { ownerId, title: 'P', instructions: 'y'.repeat(15_000) } });
  const fine = await db.taskList.create({ data: { ownerId, title: 'Fine' } });
  const homeless = await db.taskList.create({ data: { ownerId, title: 'Homeless' } });
  const full = await db.taskList.create({ data: { ownerId, title: 'Full' } });
  const long = await db.taskList.create({ data: { ownerId, title: 'Long', instructions: 'z'.repeat(5_000) } });
  await db.task.createMany({ data: [
    ...tasks(ownerId, fine.id, 1, { status: TaskStatus.DONE }),
    ...tasks(ownerId, homeless.id, 2),
    ...tasks(ownerId, full.id, 1, { status: TaskStatus.DONE, labels: Array.from({ length: 16 }, (_, i) => `l${i}`) }),
    ...tasks(ownerId, long.id, 1, { projectId: project.id }),
  ] });

  await assert.rejects(migrate(), (e: Error) => {
    assert.match(e.message, /^TASK_LIST_MIGRATION_REFUSED: /);
    assert.match(e.message, new RegExp(`list ${homeless.id} has 2 unfinished tasks in no project`));
    assert.match(e.message, new RegExp(`list ${full.id} has 1 tasks with 16 labels already`));
    assert.match(e.message, new RegExp(`project ${project.id} would hold more than 20000 characters`));
    return true;
  });
  assert.equal(await db.task.count({ where: { listId: { not: null } } }), 5);
  assert.equal(await db.taskList.count(), 4);
}));
