import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BadRequestException } from '@nestjs/common';
import { TaskStatus } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';
import { isOrbitAuthoredTurn } from '../sessions/orbit-authored-turn';
import { assertClientTurnIdNotReserved } from '../sessions/watch-turn-key';
import {
  acceptanceFailureTurnId,
  acceptanceUnavailableTurnId,
  deliverRunFailureToCreator,
  dispatchRefusalTurnId,
  parseTaskFailureBlock,
  readTaskFailureCard,
  runFailureTurnId,
  taskFailureMessage,
  taskMarkedFailedTurnId,
} from './task-failure-to-creator';

const ROUND = '0199a3f2-7c1e-7d2a-9f00-1234567890ab';
const TURN = '0199a3f2-7c1e-7d2a-9f00-1234567890cd';
const TASK = '0199a3f2-7c1e-7d2a-9f00-0000000000aa';
const RUN = '0199a3f2-7c1e-7d2a-9f00-0000000000bb';
const CREATOR = '0199a3f2-7c1e-7d2a-9f00-0000000000cc';

test('every standalone task failure key is reserved and recognised as Orbit-authored', () => {
  const keys = [
    acceptanceFailureTurnId(ROUND),
    acceptanceUnavailableTurnId(TURN),
    runFailureTurnId(RUN),
    dispatchRefusalTurnId(RUN),
    taskMarkedFailedTurnId(TASK, RUN, 1733490000000),
  ];
  for (const key of keys) {
    assert.ok(key.startsWith('task-failure:v1:'), key);
    assert.equal(isOrbitAuthoredTurn(key), true, key);
    assert.throws(() => assertClientTurnIdNotReserved(key), BadRequestException, key);
  }
});

test('ACCEPTANCE_FAILED names the task, run, both exit codes, output tail, and direct task_start guidance', () => {
  const message = taskFailureMessage({
    kind: 'ACCEPTANCE_FAILED',
    taskId: TASK,
    taskTitle: 'Contain a background-job panic',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    command: "cd src/runner-go && go test -run '^TestX$' . | grep -q PASS",
    exitCode: 1,
    expectedExitCode: 0,
    branchSha: 'f35136a075b5be73d0539d1a2f74eb552ad1b830',
    outputTail: 'bash: line 1: go: command not found\n',
  });
  assert.match(message, new RegExp(`kind="ACCEPTANCE_FAILED" task="${uuidToBase62(TASK)}" run-session="${uuidToBase62(RUN)}" task-status="FAILED"`));
  assert.match(message, /“Contain a background-job panic”/);
  assert.match(message, /exited 1; the task expects 0 \(branch at f35136a075\)/);
  assert.match(message, /go: command not found/);
  assert.match(message, /task_start\(taskId:/);
  assert.match(message, /<\/orbit-task-failure>$/);
});

test('ACCEPTANCE_FAILED handles null exit code, empty output, and truncates long tails from the front', () => {
  const quiet = taskFailureMessage({
    kind: 'ACCEPTANCE_FAILED',
    taskId: TASK,
    taskTitle: 't',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    command: 'true',
    exitCode: null,
    expectedExitCode: 0,
    branchSha: null,
    outputTail: '',
  });
  assert.match(quiet, /returned no exit code; the task expects 0\.\n/);
  assert.match(quiet, /\(no output\)/);

  const long = taskFailureMessage({
    kind: 'ACCEPTANCE_FAILED',
    taskId: TASK,
    taskTitle: 't',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    command: 'true',
    exitCode: 2,
    expectedExitCode: 0,
    branchSha: null,
    outputTail: `${'x'.repeat(5_000)}END`,
  });
  assert.match(long, /…x+END\n/);
  assert.ok(long.length < 3_500);
});

test('ACCEPTANCE_UNAVAILABLE reports the reason and remaining task status', () => {
  const message = taskFailureMessage({
    kind: 'ACCEPTANCE_UNAVAILABLE',
    taskId: TASK,
    taskTitle: 'Verify build',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    command: 'npm test',
    expectedExitCode: 0,
    reason: 'runner disconnected before reporting exit code',
    outputTail: '',
  });
  assert.match(message, /kind="ACCEPTANCE_UNAVAILABLE".*task-status="OPEN"/);
  assert.match(message, /task status remains OPEN; expected exit code 0/);
  assert.match(message, /runner disconnected before reporting exit code/);
});

test('RUN_FAILED reports runtime, work stats, error, and status-specific retry note', () => {
  const openMsg = taskFailureMessage({
    kind: 'RUN_FAILED',
    taskId: TASK,
    taskTitle: 'Fix plan-usage sheet',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    engine: 'kimi',
    provider: 'kimi',
    model: 'kimi-code/k3',
    numTurns: 1,
    changedFiles: 0,
    branch: 'orbit/task-fix-plan-usage',
    error: 'session/prompt: The engine is currently overloaded ({"code":"provider.overloaded"})',
  });
  assert.match(openMsg, /kind="RUN_FAILED".*task-status="OPEN"/);
  assert.match(openMsg, /Runtime: kimi \/ kimi \/ kimi-code\/k3/);
  assert.match(openMsg, /Turns: 1 · Changed files: 0 · Branch: orbit\/task-fix-plan-usage/);
  assert.match(openMsg, /provider\.overloaded/);
  assert.match(openMsg, /Because the task status is still OPEN, task_start/);
  assert.ok(openMsg.includes(`session_complete(sessionId: "${uuidToBase62(RUN)}")`));
  assert.match(openMsg, /leave the failed run open for them/);

  const failedMsg = taskFailureMessage({
    kind: 'RUN_FAILED',
    taskId: TASK,
    taskTitle: 'Fix plan-usage sheet',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    engine: 'claude',
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    numTurns: 3,
    changedFiles: 2,
    branch: null,
    error: 'fatal crash',
  });
  assert.match(failedMsg, /Orbit moves a FAILED task back to IN_PROGRESS automatically/);
});

test('DISPATCH_REFUSED warns against blind task_start and includes next step', () => {
  const message = taskFailureMessage({
    kind: 'DISPATCH_REFUSED',
    taskId: TASK,
    taskTitle: 'Land change',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    code: 'BASE_REF_NOT_FOUND',
    fixAction: 'FIX_REF',
    ref: 'refs/heads/missing',
    reason: 'refs/heads/missing does not exist on origin',
  });
  assert.match(message, /kind="DISPATCH_REFUSED"/);
  assert.match(message, /BASE_REF_NOT_FOUND/);
  assert.match(message, /Do not blindly call task_start/);
});

test('TASK_MARKED_FAILED quotes the latest task comment', () => {
  const message = taskFailureMessage({
    kind: 'TASK_MARKED_FAILED',
    taskId: TASK,
    taskTitle: 'Investigate flake',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    comment: 'Blocked: target staging database is unreachable from this runner.',
  });
  assert.match(message, /kind="TASK_MARKED_FAILED"/);
  assert.match(message, /target staging database is unreachable/);
});

test('deliverRunFailureToCreator defers when deferToReplacement is set and replacementOf matches', async () => {
  let createdTurns = 0;
  const fakeDb = {
    task: {
      findUnique: async () => ({
        ownerId: 'owner-1',
        title: 'Standalone task',
        status: TaskStatus.OPEN,
        projectId: null,
        creatorSessionId: CREATOR,
      }),
    },
    session: {
      findUnique: async () => ({
        id: RUN,
        taskId: TASK,
        startsTaskWork: true,
        runSource: 'MANUAL',
        failureKind: 'CAPACITY',
        error: 'model at capacity',
        accountHealthEffect: 'SUSPECT',
        admissionFailure: true,
        retryAt: null,
        engine: 'codex',
        provider: 'codex',
        model: 'gpt-5',
        numTurns: 0,
        branch: null,
        changedFiles: [],
        turnState: null,
        finishedAt: new Date(),
        endReason: null,
        lastTurnOutcome: 'FAILED',
        deletedAt: null,
      }),
      count: async () => 0,
    },
    conversationTurn: {
      findFirst: async () => null,
    },
  };
  const fakeSessions = {
    createTurn: async () => {
      createdTurns++;
      return { turnId: 't1', seq: 1, kind: 'message', placement: 'queued' };
    },
  };
  const res = await deliverRunFailureToCreator(fakeDb as never, fakeSessions as never, TASK, RUN, {
    deferToReplacement: true,
  });
  assert.equal(res, 'DEFERRED');
  assert.equal(createdTurns, 0);
});

test('parseTaskFailureBlock round-trips all five failure kinds produced by taskFailureMessage', () => {
  const runCard = parseTaskFailureBlock(taskFailureMessage({
    kind: 'RUN_FAILED',
    taskId: TASK,
    taskTitle: 'Fix plan-usage sheet',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    engine: 'opencode',
    provider: 'opencode',
    model: 'opencode/deepseek-v4.1-flash-free',
    numTurns: 0,
    changedFiles: 0,
    branch: 'orbit/task-fix-plan-usage',
    error: 'opencode runtime not initialized',
  }));
  assert.deepEqual(runCard, {
    kind: 'RUN_FAILED',
    taskId: TASK,
    title: 'Fix plan-usage sheet',
    taskStatus: 'OPEN',
    runSessionId: RUN,
    state: 'OPEN',
    runtime: 'opencode / deepseek-v4.1-flash-free',
    numTurns: 0,
    changedFiles: 0,
    branch: 'orbit/task-fix-plan-usage',
    detail: 'opencode runtime not initialized',
  });

  const accCard = parseTaskFailureBlock(taskFailureMessage({
    kind: 'ACCEPTANCE_FAILED',
    taskId: TASK,
    taskTitle: 'Contain panic',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    command: 'go test ./...',
    exitCode: 42,
    expectedExitCode: 0,
    branchSha: 'f35136a075b5be73d0539d1a2f74eb552ad1b830',
    outputTail: 'go: command not found\n',
  }));
  assert.deepEqual(accCard, {
    kind: 'ACCEPTANCE_FAILED',
    taskId: TASK,
    title: 'Contain panic',
    taskStatus: 'FAILED',
    runSessionId: RUN,
    state: 'OPEN',
    command: 'go test ./...',
    exitCode: 42,
    expectedExitCode: 0,
    branch: 'f35136a075',
    detail: 'go: command not found',
  });

  const unavailCard = parseTaskFailureBlock(taskFailureMessage({
    kind: 'ACCEPTANCE_UNAVAILABLE',
    taskId: TASK,
    taskTitle: 'Verify build',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    command: 'npm test',
    expectedExitCode: 0,
    reason: 'runner disconnected',
    outputTail: '',
  }));
  assert.deepEqual(unavailCard, {
    kind: 'ACCEPTANCE_UNAVAILABLE',
    taskId: TASK,
    title: 'Verify build',
    taskStatus: 'OPEN',
    runSessionId: RUN,
    state: 'OPEN',
    command: 'npm test',
    expectedExitCode: 0,
    detail: 'runner disconnected',
  });

  const refCard = parseTaskFailureBlock(taskFailureMessage({
    kind: 'DISPATCH_REFUSED',
    taskId: TASK,
    taskTitle: 'Land change',
    taskStatus: TaskStatus.OPEN,
    runSessionId: null,
    code: 'BASE_REF_NOT_FOUND',
    fixAction: 'FIX_REF',
    ref: 'refs/heads/missing',
    reason: 'refs/heads/missing does not exist on origin',
  }));
  assert.equal(refCard?.kind, 'DISPATCH_REFUSED');
  assert.equal(refCard?.runSessionId, null);
  assert.equal(refCard?.code, 'BASE_REF_NOT_FOUND');
  assert.equal(refCard?.detail, 'refs/heads/missing does not exist on origin');
  assert.ok(refCard?.nextStep && refCard.nextStep.length > 0);

  const markedCard = parseTaskFailureBlock(taskFailureMessage({
    kind: 'TASK_MARKED_FAILED',
    taskId: TASK,
    taskTitle: 'Investigate flake',
    taskStatus: TaskStatus.FAILED,
    runSessionId: RUN,
    comment: 'Blocked: staging credentials missing.',
  }));
  assert.deepEqual(markedCard, {
    kind: 'TASK_MARKED_FAILED',
    taskId: TASK,
    title: 'Investigate flake',
    taskStatus: 'FAILED',
    runSessionId: RUN,
    state: 'OPEN',
    detail: 'Blocked: staging credentials missing.',
  });

  assert.equal(parseTaskFailureBlock('not a block'), null);
});

test('readTaskFailureCard resolves live state (OPEN, RETRIED, FILED, DONE, CANCELLED, DELETED)', async () => {
  const content = taskFailureMessage({
    kind: 'RUN_FAILED',
    taskId: TASK,
    taskTitle: 'Standalone task',
    taskStatus: TaskStatus.OPEN,
    runSessionId: RUN,
    engine: 'opencode',
    provider: 'opencode',
    model: 'deepseek',
    numTurns: 0,
    changedFiles: 0,
    branch: null,
    error: 'boom',
  });
  const turn = { clientTurnId: runFailureTurnId(RUN), content };

  const mkDb = (
    task: { title: string; status: TaskStatus } | null,
    run: { createdAt: Date; completedAt: Date | null; archivedAt: Date | null; deletedAt: Date | null } | null,
    newer: { id: string } | null,
  ) => ({
    task: { findFirst: async () => task },
    session: {
      findFirst: async (q: { where?: { id?: unknown } }) => (q?.where?.id === RUN ? run : newer),
    },
  });

  assert.equal(
    (await readTaskFailureCard(mkDb(null, null, null) as never, 'owner', turn))?.state,
    'DELETED',
  );
  assert.equal(
    (await readTaskFailureCard(mkDb({ title: 'Standalone task', status: TaskStatus.DONE }, null, null) as never, 'owner', turn))?.state,
    'DONE',
  );
  assert.equal(
    (await readTaskFailureCard(mkDb({ title: 'Standalone task', status: TaskStatus.CANCELLED }, null, null) as never, 'owner', turn))?.state,
    'CANCELLED',
  );
  assert.equal(
    (await readTaskFailureCard(mkDb(
      { title: 'Standalone task', status: TaskStatus.OPEN },
      { createdAt: new Date(1000), completedAt: null, archivedAt: null, deletedAt: null },
      { id: 'newer-run' },
    ) as never, 'owner', turn))?.state,
    'RETRIED',
  );
  assert.equal(
    (await readTaskFailureCard(mkDb(
      { title: 'Standalone task', status: TaskStatus.OPEN },
      { createdAt: new Date(1000), completedAt: new Date(2000), archivedAt: new Date(2000), deletedAt: null },
      null,
    ) as never, 'owner', turn))?.state,
    'FILED',
  );
  assert.equal(
    (await readTaskFailureCard(mkDb(
      { title: 'Standalone task', status: TaskStatus.OPEN },
      { createdAt: new Date(1000), completedAt: null, archivedAt: null, deletedAt: null },
      null,
    ) as never, 'owner', turn))?.state,
    'OPEN',
  );
  assert.equal(
    await readTaskFailureCard(mkDb(null, null, null) as never, 'owner', { clientTurnId: 'regular-turn', content }),
    null,
  );
});
