import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CreatorType } from '@prisma/client';
import { TaskStatus } from '@orbit/shared';
import { renderRawQuery } from '../test-support/prisma-transaction-double';
import { TaskListsService } from './task-lists.service';

const OWNER_ID = '00000000-0000-7000-8000-000000000001';
const LIST_ID = '00000000-0000-7000-8000-000000000002';
const CREATOR_ID = '00000000-0000-7000-8000-000000000003';

test('named task list rows expose the same dependency lock state as the main task list', async () => {
  const tasks = ['none', 'ready', 'blocked', 'failed'].map((id) => ({
    id,
    creatorType: CreatorType.USER,
    creatorId: CREATOR_ID,
  }));
  let dependencyWhere: unknown;
  const service = new TaskListsService(
    {
      taskList: {
        findFirst: async () => ({ id: LIST_ID, title: 'Pipeline', tasks }),
      },
      // No work session carries any of these tasks.
      $queryRaw: async () => [],
      taskDependency: {
        findMany: async (args: any) => {
          dependencyWhere = args.where;
          return [
            { taskId: 'ready', dependsOnTaskId: 'p1', dependsOnTask: { status: TaskStatus.DONE } },
            { taskId: 'blocked', dependsOnTaskId: 'p1', dependsOnTask: { status: TaskStatus.DONE } },
            {
              taskId: 'blocked',
              dependsOnTaskId: 'p2',
              dependsOnTask: { status: TaskStatus.IN_PROGRESS },
            },
            {
              taskId: 'failed',
              dependsOnTaskId: 'p3',
              dependsOnTask: { status: TaskStatus.CANCELLED },
            },
          ];
        },
      },
      // §13.3 DEP asks which prerequisites are CHECKS. None of these are, so the epoch read stops
      // at its first query — this stub is what says so.
      task: { findMany: async () => [] },
      user: {
        findMany: async () => [{ id: CREATOR_ID, name: 'Owner' }],
      },
      workspace: { findMany: async () => [] },
    } as never,
    {} as never,
    // Only the list console opens sessions; this spec never reaches it.
    {} as never,
  );

  const result = await service.get(OWNER_ID, LIST_ID);
  const stateById = Object.fromEntries(
    result.tasks.map((task) => [
      task.id,
      { dependencyState: task.dependencyState, blocked: task.blocked },
    ]),
  );

  assert.deepEqual(dependencyWhere, { task: { ownerId: OWNER_ID, listId: LIST_ID } });
  assert.deepEqual(stateById, {
    none: { dependencyState: 'NONE', blocked: false },
    ready: { dependencyState: 'READY', blocked: false },
    blocked: { dependencyState: 'BLOCKED', blocked: true },
    failed: { dependencyState: 'BLOCKED_FAILED', blocked: true },
  });
});

test('deleting a list disarms its tasks before tearing down their runs', async () => {
  const calls: string[] = [];
  let updateArgs: any;
  let sessionWhere: unknown;
  // The disarm and the delete are one transaction under the owner graph mutex — two multi-row
  // `task` writes have to take their rows in an order somebody else can share
  // (common/lock-order.ts, I1) — so the double has to be able to hand itself back as the tx.
  const prismaDouble: Record<string, unknown> = {
    taskList: {
      findFirst: async () => ({ id: LIST_ID, title: 'Pipeline', tasks: [] }),
      delete: async () => {
        calls.push('deleteList');
        return { id: LIST_ID };
      },
    },
    session: {
      groupBy: async () => [],
      findMany: async (args: any) => {
        calls.push('findSessions');
        sessionWhere = args.where;
        return [{ id: 'session-a' }, { id: 'session-b' }];
      },
    },
    task: {
      updateMany: async (args: any) => {
        calls.push('disarm');
        updateArgs = args;
        return { count: 2 };
      },
    },
    taskDependency: { findMany: async () => [] },
    user: { findMany: async () => [] },
    workspace: { findMany: async () => [] },
    $queryRaw: async (...args: unknown[]) => {
      calls.push(`lock:${/FROM "(\w+)"/.exec(renderRawQuery(args).text)?.[1]}`);
      return [{ id: OWNER_ID }];
    },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaDouble),
  };
  const service = new TaskListsService(
    prismaDouble as never,
    {
      publishForUser: (_ownerId: string, type: string, payload: unknown) => {
        calls.push(`publish:${type}:${JSON.stringify(payload)}`);
      },
    } as never,
    {
      cancel: async (_ownerId: string, id: string) => {
        calls.push(`cancel:${id}`);
        return true;
      },
    } as never,
  );

  assert.deepEqual(await service.remove(OWNER_ID, LIST_ID), { ok: true });
  // The sessions have to be read while the tasks still point at the list, and the tasks have to
  // stop being auto-run before anything is cancelled — the other order lets the sweep re-dispatch
  // whatever it catches in between.
  assert.deepEqual(calls, [
    'findSessions',
    'lock:user',
    'lock:account',
    'disarm',
    'deleteList',
    'publish:task_changed:{"taskIds":[],"resync":true}',
    'cancel:session-a',
    'cancel:session-b',
    `publish:task_list_changed:"${LIST_ID}"`,
  ]);
  assert.deepEqual(sessionWhere, {
    ownerId: OWNER_ID,
    task: { listId: LIST_ID },
    // Held: every run that has not been released (TASK_OCCUPYING's rows, on `finished_at`).
    finishedAt: null,
  });
  // Disarmed *and* released. The hold belonged to the list that is going away, so leaving it set
  // would leave tasks that can neither start themselves, be started, nor ever be resumed.
  assert.deepEqual(updateArgs, {
    where: { ownerId: OWNER_ID, listId: LIST_ID },
    data: { autoRunWhenReady: false, dispatchHold: false },
  });
});

test('a runner that will not answer does not fail the delete', async () => {
  let deleted = false;
  const prismaDouble: Record<string, unknown> = {
    taskList: {
      findFirst: async () => ({ id: LIST_ID, title: 'Pipeline', tasks: [] }),
      delete: async () => {
        deleted = true;
        return { id: LIST_ID };
      },
    },
    session: { groupBy: async () => [], findMany: async () => [{ id: 'session-a' }] },
    task: { updateMany: async () => ({ count: 1 }) },
    taskDependency: { findMany: async () => [] },
    user: { findMany: async () => [] },
    workspace: { findMany: async () => [] },
    $queryRaw: async () => [{ id: OWNER_ID }],
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(prismaDouble),
  };
  const service = new TaskListsService(
    prismaDouble as never,
    { publishForUser: () => undefined } as never,
    { cancel: async () => { throw new Error('runner offline'); } } as never,
  );

  assert.deepEqual(await service.remove(OWNER_ID, LIST_ID), { ok: true });
  assert.equal(deleted, true);
});

// GET /task-lists/:id embeds every task the list has. On the FineWeb list — 27,548 tasks — that
// is 19MB and well over a second of database time to answer a request whose caller (a page title,
// a header) wanted one string; clients that fetched it locked up on the response. `tasks=none`
// is the way to ask for the list without its contents.
test('the header read fetches the list alone, with no task join at all', async () => {
  let findArgs: any;
  const service = new TaskListsService(
    {
      taskList: {
        findFirst: async (args: any) => {
          findArgs = args;
          return { id: LIST_ID, title: 'FineWeb Parquet' };
        },
      },
      // Reaching any of these would mean the header read is still walking the list's contents.
      $queryRaw: async () => assert.fail('header read must not query sessions'),
      taskDependency: {
        findMany: async () => assert.fail('header read must not query dependencies'),
      },
    } as never,
    {} as never,
    {} as never,
  );

  const list = await service.getHeader(OWNER_ID, LIST_ID);

  assert.equal(list.title, 'FineWeb Parquet');
  assert.equal('tasks' in list, false);
  assert.deepEqual(findArgs, { where: { id: LIST_ID, ownerId: OWNER_ID } });
});

test('a header read for someone else’s list is a 404, not an empty list', async () => {
  const service = new TaskListsService(
    { taskList: { findFirst: async () => null } } as never,
    {} as never,
    {} as never,
  );

  await assert.rejects(() => service.getHeader(OWNER_ID, LIST_ID), /task list not found/);
});

test('the list index projects no instructions, whatever else it carries', async () => {
  let selected: Record<string, unknown> = {};
  const service = new TaskListsService(
    {
      taskList: {
        findMany: async (args: any) => {
          selected = args.select;
          return [{ id: LIST_ID, title: 'FineWeb Parquet', taskCount: 27468, taskDoneCount: 0 }];
        },
      },
      // The grouped counts left: running tasks (in SQL) and tasks outside projects. The DONE count
      // used to be a third one here and is now a column of the row above (0287).
      task: { groupBy: async () => [] },
      $queryRaw: async () => [],
    } as never,
    {} as never,
    {} as never,
  );

  const [list] = await service.list(OWNER_ID);

  // A projection, not an include — otherwise every column rides along again the moment one is added.
  assert.equal(selected.instructions, undefined);
  assert.equal(selected.title, true);
  // The count comes off the list row. Asking Prisma for the relation aggregate instead compiles to
  // an unfiltered `GROUP BY list_id` over the whole `task` table on every poll of this index (0280).
  assert.equal(selected.taskCount, true);
  // The other half of `completed`, off the same row and for the same reason (0287). Asserted on the
  // projection rather than only through the number, so a read that stopped selecting it fails here
  // instead of quietly comparing `undefined` against the total and calling every list unfinished.
  assert.equal(selected.taskDoneCount, true);
  assert.equal(selected._count, undefined);
  // …and is still answered as `_count: { tasks }`: it is what the shipped macOS/iOS clients decode
  // into `taskCount` for the drawer badge and the scope-menu labels, and what the `tasklist_list`
  // MCP tool advertises. The maintained column is an implementation of that number, not a new shape.
  assert.deepEqual(list._count, { tasks: 27468 });
  assert.equal((list as Record<string, unknown>).taskCount, undefined);
  assert.equal(list.runningTasks, 0);
  // No task is DONE, so a list holding 27,468 of them is not finished.
  assert.equal(list.completed, false);
});
