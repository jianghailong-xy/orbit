import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CreatorType, TaskStatus } from '@prisma/client';
import { postRunFailureComment, reclaimStalledTask } from './reclaim-stalled-task';

// Minimal fake of the bits of Prisma.TransactionClient postRunFailureComment touches:
// it reads the task and the failed session, then creates one comment. We capture the created comment.
function fakeTx(task: unknown, session: unknown = null) {
  const created: any[] = [];
  const tx = {
    task: { findUnique: async () => task },
    session: { findUnique: async () => session },
    modelProvider: { findUnique: async () => ({ label: 'Youdao' }) },
    taskComment: {
      create: async ({ data }: { data: any }) => {
        created.push(data);
        return data;
      },
    },
  };
  return { tx: tx as any, created };
}

test('failure comment is attributed to the assignee workspace when set', async () => {
  const { tx, created } = fakeTx({
    assigneeId: 'workspace-1',
    creatorType: CreatorType.USER,
    creatorId: 'user-1',
  });
  await postRunFailureComment(tx, 'task-1', 'session-1', 'API Error: blocked');
  assert.equal(created.length, 1);
  assert.equal(created[0].authorType, CreatorType.AGENT);
  assert.equal(created[0].authorId, 'workspace-1');
  assert.equal(created[0].taskId, 'task-1');
  assert.match(created[0].body, /API Error: blocked/);
});

test('falls back to the task creator when there is no assignee', async () => {
  const { tx, created } = fakeTx({
    assigneeId: null,
    creatorType: CreatorType.USER,
    creatorId: 'user-1',
  });
  await postRunFailureComment(tx, 'task-1', 'session-1', 'run failed');
  assert.equal(created[0].authorType, CreatorType.USER);
  assert.equal(created[0].authorId, 'user-1');
});

// The comment names the class as its card does and says who acts next; the raw reason stays whole under it.
const HEAD = '**Run failed (recorded by Orbit)**\n\nA run session of this task stopped on a run error and did not finish.\n\n';
const PER_CLASS: [string, Record<string, unknown>, string, string][] = [
  ['HARNESS', { failureCode: 'ENGINE_EXITED' }, 'Orbit hit a problem (HARNESS, `ENGINE_EXITED`).', "This wasn't caused by the task. Run this task again to retry."],
  ['PROVIDER_LIMIT', { failureKind: 'USAGE_LIMIT' }, 'Usage limit reached (PROVIDER_LIMIT, `USAGE_LIMIT`).', 'Run this task again once the limit resets, or on another account or model.'],
  ['PROVIDER_UNAVAILABLE', { failureKind: 'CAPACITY' }, 'Provider unavailable (PROVIDER_UNAVAILABLE, `CAPACITY`).', "This wasn't caused by the task. Run this task again to retry."],
  ['AUTH', { failureKind: 'CREDENTIAL_REFUSED' }, 'Sign in to Claude Code (AUTH, `CREDENTIAL_REFUSED`).', 'Fix the sign-in or the account on Machines & models, then run this task again.'],
  ['SETUP', { failureCode: 'ENGINE_NOT_INSTALLED' }, "studio-mac isn't ready for this run (SETUP, `ENGINE_NOT_INSTALLED`).", "Fix the machine's or the project's set-up, then run this task again."],
  ['REQUEST', { failureKind: 'REQUEST_REFUSED' }, 'Claude refused this message (REQUEST, `REQUEST_REFUSED`).', 'Running this task again as it is will get the same answer. Change what it asks first.'],
  ['TASK_CHECK', { failureCode: 'CHECK_MISMATCH' }, "The task's check failed (TASK_CHECK, `CHECK_MISMATCH`).", "Fix the work until the task's check passes, then run this task again."],
  ['POLICY_GATE', { sourceRefusalCode: 'DEPENDENCY_BASE_NOT_LANDED' }, 'Waiting for a prerequisite (POLICY_GATE, `DEPENDENCY_BASE_NOT_LANDED`).', 'This is a wait, not a fault in the work. Run this task again once the prerequisite is there.'],
];
const TASK_ROW = { assigneeId: 'workspace-1', creatorType: CreatorType.USER, creatorId: 'user-1' };
for (const [cls, facts, title, next] of PER_CLASS) {
  test(`failure comment per class: ${cls}`, async () => {
    const { tx, created } = fakeTx(TASK_ROW, {
      error: 'raw words', provider: 'claude', engine: 'claude', assignedRunner: { name: 'mac', displayName: 'studio-mac' }, ...facts,
    });
    await postRunFailureComment(tx, 'task-1', 'session-1', 'raw words');
    assert.equal(created[0].body, `${HEAD}${title}\n\nReason:\nraw words\n\n${next}`);
  });
}

test('a failure nothing classifies keeps the reason alone', async () => {
  for (const session of [null, { error: 'raw words', failureCode: 'UNCLASSIFIED' }, { error: 'raw words' }]) {
    const { tx, created } = fakeTx(TASK_ROW, session);
    await postRunFailureComment(tx, 'task-1', 'session-1', 'raw words');
    assert.equal(created[0].body, `${HEAD}Reason:\nraw words\n\nRun this task again to retry.`);
  }
});

test('no-op when the task no longer exists', async () => {
  const { tx, created } = fakeTx(null);
  await postRunFailureComment(tx, 'gone', 'session-1', 'run failed');
  assert.equal(created.length, 0);
});

const TASK = '550e8400-e29b-41d4-a716-446655440000';

function fixture(occupied: number, changed: number) {
  const writes: unknown[] = [];
  const tx = {
    session: { count: async () => occupied },
    task: {
      updateMany: async (args: unknown) => {
        writes.push(args);
        return { count: changed };
      },
    },
  };
  return { tx, writes };
}

test('reclaim reports the exact IN_PROGRESS status transition', async () => {
  const f = fixture(0, 1);

  assert.equal(await reclaimStalledTask(f.tx as never, TASK, TaskStatus.FAILED), true);
  assert.deepEqual(f.writes, [{
    where: { id: TASK, status: 'IN_PROGRESS' },
    data: { status: TaskStatus.FAILED },
  }]);
});

test('reclaim reports false when another session still occupies the task', async () => {
  const f = fixture(1, 1);

  assert.equal(await reclaimStalledTask(f.tx as never, TASK), false);
  assert.deepEqual(f.writes, []);
});

test('reclaim reports false when the task no longer has IN_PROGRESS status', async () => {
  const f = fixture(0, 0);

  assert.equal(await reclaimStalledTask(f.tx as never, TASK), false);
  assert.equal(f.writes.length, 1, 'the conditional update was attempted once');
});
