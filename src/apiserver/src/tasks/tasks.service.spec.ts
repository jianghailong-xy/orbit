import assert from 'node:assert/strict';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { test } from 'node:test';
import { TasksService } from './tasks.service';
import type { DependencyEdge } from './task-dependencies';

const TASK_A = '550e8400-e29b-41d4-a716-446655440000';
const TASK_B = '550e8400-e29b-41d4-a716-446655440001';
const TASK_C = '550e8400-e29b-41d4-a716-446655440002';

function taskServiceFixture(
  edges: DependencyEdge[] = [],
  ownedIds = new Set([TASK_A, TASK_B, TASK_C]),
) {
  const calls: string[] = [];
  let createdEdges: DependencyEdge[] = [];
  let dependencyReads = 0;
  const published: unknown[][] = [];

  const task = {
    findMany: async () => [],
    count: async ({ where }: any) =>
      where.id.in.filter((id: string) => ownedIds.has(id)).length,
    update: async ({ where, data }: any) => {
      calls.push('update');
      return { id: where.id, title: data.title ?? 'Task A', status: data.status ?? 'OPEN' };
    },
    create: async ({ data }: any) => {
      calls.push('task-create');
      return { id: TASK_A, ...data };
    },
  };
  const taskDependency = {
    findMany: async () => {
      dependencyReads += 1;
      return edges;
    },
    deleteMany: async () => {
      calls.push('delete');
      return { count: edges.length };
    },
    createMany: async ({ data }: { data: DependencyEdge[] }) => {
      calls.push('create');
      createdEdges = data;
      return { count: data.length };
    },
    create: async ({ data }: { data: DependencyEdge }) => {
      calls.push('create');
      createdEdges = [data];
      return data;
    },
  };
  const prisma = {
    task,
    taskDependency,
    // Unit L4's plan preflight: this fixture's world has no projects, workspaces or providers, and
    // declares no crossing, so every one of these answers "nothing to say".
    project: { findMany: async () => [] },
    workspace: { findMany: async () => [] },
    modelProvider: { findMany: async () => [] },
    projectHandoffApproval: { findFirst: async () => null },
    $transaction: async (fn: (tx: any) => Promise<unknown>) => {
      calls.push('transaction');
      return fn({
        task,
        taskDependency,
        // Labelled by what the statement is for, so the recorded sequence reads as the canonical
        // lock order (common/lock-order.ts): the owner graph mutex, then the creator Sessions
        // this task write will foreign-key check, then the writes.
        $queryRaw: async (...args: unknown[]) => {
          const sql = renderRawQuery(args).text;
          calls.push(/creator_session_id/.test(sql) ? 'creator-sessions' : `lock:${/FROM "(\w+)"/.exec(sql)?.[1]}`);
          return [{ id: 'owner' }];
        },
      });
    },
  };
  const service = new TasksService(
    prisma as never,
    {} as never,
    { publishForUser: (...args: unknown[]) => published.push(args) } as never,
  );
  const ownedTask = async () => ({
    id: TASK_A,
    title: 'Task A',
    status: 'OPEN',
    creatorSessionId: null,
  });
  (service as any).get = ownedTask;
  (service as any).loadDetail = ownedTask;

  return {
    service,
    calls,
    createdEdges: () => createdEdges,
    dependencyReads: () => dependencyReads,
    published,
  };
}

test('create publishes a task and its initial DAG edges in one owner-locked transaction', async () => {
  const fixture = taskServiceFixture();

  await fixture.service.create('owner', {
    title: 'Task A',
    dependsOnTaskIds: [TASK_B, TASK_C],
  });

  assert.deepEqual(fixture.calls, ['transaction', 'lock:user', 'lock:account', 'task-create', 'create']);
  assert.deepEqual(fixture.createdEdges(), [
    { taskId: TASK_A, dependsOnTaskId: TASK_B },
    { taskId: TASK_A, dependsOnTaskId: TASK_C },
  ]);
});

test('update atomically replaces and deduplicates an existing task dependency set', async () => {
  const fixture = taskServiceFixture([{ taskId: TASK_A, dependsOnTaskId: TASK_B }]);

  await fixture.service.update('owner', TASK_A, {
    dependsOnTaskIds: [TASK_B, TASK_B, TASK_C],
  });

  // No 'creator-sessions': since 0132 a dependency replacement writes the task row exactly once
  // (`task.update`), because the edge write advances `task_dependency_revision` instead of
  // re-writing the dependent Task. One write of a row does not re-check its foreign keys, so
  // there is no creator Session to pre-lock (common/lock-order.ts, I2).
  assert.deepEqual(fixture.calls, [
    'transaction',
    'lock:user',
    'lock:account',
    'update',
    'delete',
    'create',
  ]);
  assert.deepEqual(fixture.createdEdges(), [
    { taskId: TASK_A, dependsOnTaskId: TASK_B },
    { taskId: TASK_A, dependsOnTaskId: TASK_C },
  ]);
  assert.deepEqual(fixture.published, [[
    'owner', 'task_changed', { taskIds: [TASK_A], resync: false },
  ]]);
});

test('an empty dependency replacement clears all prerequisites', async () => {
  const fixture = taskServiceFixture([{ taskId: TASK_A, dependsOnTaskId: TASK_B }]);

  await fixture.service.update('owner', TASK_A, { dependsOnTaskIds: [] });

  assert.deepEqual(fixture.calls, ['transaction', 'lock:user', 'lock:account', 'update', 'delete']);
  assert.deepEqual(fixture.createdEdges(), []);
  assert.equal(fixture.dependencyReads(), 0);
  assert.deepEqual(fixture.published, [[
    'owner', 'task_changed', { taskIds: [TASK_A], resync: false },
  ]]);
});

test('omitting dependsOnTaskIds leaves dependency rows untouched', async () => {
  const fixture = taskServiceFixture([{ taskId: TASK_A, dependsOnTaskId: TASK_B }]);

  await fixture.service.update('owner', TASK_A, { title: 'Renamed' });

  assert.deepEqual(fixture.calls, ['update']);
  assert.equal(fixture.dependencyReads(), 0);
  assert.deepEqual(fixture.published, [[
    'owner', 'task_changed', { taskIds: [TASK_A], resync: false },
  ]]);
});

test('dependency replacement rejects self-dependencies and cycles before writing', async () => {
  const self = taskServiceFixture();
  await assert.rejects(
    self.service.update('owner', TASK_A, { dependsOnTaskIds: [TASK_A] }),
    /cannot depend on itself/,
  );
  assert.deepEqual(self.calls, []);

  const cycle = taskServiceFixture([{ taskId: TASK_B, dependsOnTaskId: TASK_A }]);
  await assert.rejects(
    cycle.service.update('owner', TASK_A, { dependsOnTaskIds: [TASK_B] }),
    /would create a cycle/,
  );
  assert.deepEqual(cycle.calls, ['transaction', 'lock:user', 'lock:account']);
});

test('dependency replacement rejects a task outside the owner scope', async () => {
  const fixture = taskServiceFixture([], new Set([TASK_A, TASK_B]));
  await assert.rejects(
    fixture.service.update('owner', TASK_A, { dependsOnTaskIds: [TASK_C] }),
    /task not found/,
  );
  assert.deepEqual(fixture.calls, []);
});

// Both sides take the rank-10 owner mutex and nothing else. Under 0122 they also took a rank-30
// pre-lock, because `task_dependency_dispatch_touch` re-wrote the dependent Task and so re-checked
// `task_creator_session_id_fkey`; 0132 advances `task_dependency_revision` instead, and an edge
// write now touches no Session at all (common/lock-order.ts, I2).
test('single-edge add and remove use the same owner-scoped graph lock', async () => {
  const add = taskServiceFixture();
  await add.service.addDependency('owner', TASK_A, TASK_B);
  assert.deepEqual(add.calls, ['transaction', 'lock:user', 'lock:account', 'create']);
  assert.deepEqual(add.published, [[
    'owner', 'task_changed', { taskIds: [TASK_A], resync: false },
  ]]);

  const remove = taskServiceFixture([{ taskId: TASK_A, dependsOnTaskId: TASK_B }]);
  await remove.service.removeDependency('owner', TASK_A, TASK_B);
  assert.deepEqual(remove.calls, ['transaction', 'lock:user', 'lock:account', 'delete']);
  assert.deepEqual(remove.published, [[
    'owner', 'task_changed', { taskIds: [TASK_A], resync: false },
  ]]);
});
