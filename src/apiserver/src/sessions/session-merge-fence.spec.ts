import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ConflictException } from '@nestjs/common';
import { RunStatus } from '@orbit/shared';
import { isReleasedStatus } from '../common/session-release';
import { SESSION_MERGE_BESIDE_TURN_V1, SESSION_MERGE_RECOVERY_V1, type MergeRecovery } from '@orbit/shared';
import { SessionsService } from './sessions.service';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const OWNER_ID = '22222222-2222-4222-8222-222222222222';
const OPERATION_OWNER = '33333333-3333-4333-8333-333333333333';

function harness(overrides: Record<string, unknown> = {}, capabilities = [SESSION_MERGE_RECOVERY_V1]) {
  const session = {
    id: SESSION_ID,
    ownerId: OWNER_ID,
    requestedById: OWNER_ID,
    status: RunStatus.AWAITING_INPUT,
    cancelRequestedAt: null,
    isolationStatus: 'worktree',
    branch: 'orbit/session',
    assignedRunnerId: 'runner-1',
    workspaceId: 'workspace-1',
    mergeStatus: null,
    commitStatus: null,
    commitOperationOwner: null,
    // A terminal row carries its release column (session_release_fact_chk).
    ...(isReleasedStatus(String(overrides.status ?? RunStatus.AWAITING_INPUT)) ? { finishedAt: new Date() } : {}),
    ...overrides,
  };
  const lockCalls: unknown[][] = [];
  const writes: unknown[] = [];
  const workspaceWrites: unknown[] = [];
  // Transaction commits and runner wakes, in the order they happened.
  const order: string[] = [];
  const tx = {
    runner: { findUnique: async () => ({ capabilities }) },
    $queryRaw: async (...args: unknown[]) => {
      lockCalls.push(args);
      return [{ id: SESSION_ID }];
    },
    session: {
      findUniqueOrThrow: async () => session,
      update: async (args: unknown) => {
        writes.push(args);
        return session;
      },
    },
  };
  const prisma = {
    $transaction: async (fn: (client: typeof tx) => unknown) => {
      const result = await fn(tx);
      order.push('commit');
      return result;
    },
    workspace: {
      update: async (args: unknown) => {
        workspaceWrites.push(args);
      },
    },
  } as never;
  const realtime = {
    notifyRunnerWake: (runnerId: string) => order.push(`wake ${runnerId}`),
    publishSessionUpdated: () => order.push('published'),
  } as never;
  return {
    service: new SessionsService(prisma, {} as never, realtime),
    lockCalls,
    writes,
    workspaceWrites,
    order,
  };
}

function sql(call: unknown[] | undefined): string {
  const first = call?.[0];
  // A tagged-template call hands the strings array first; `Prisma.sql\`\`` hands a single object
  // carrying `.strings`. `[K6]`'s gate reads through the second form, so both have to be readable
  // here or a query would silently count as "not the lock" because of how it was spelled.
  if (Array.isArray(first)) return (first as readonly string[]).join('?');
  const strings = (first as { strings?: readonly string[] } | undefined)?.strings;
  if (Array.isArray(strings)) return strings.join('?');
  return String((first as { text?: string } | undefined)?.text ?? '');
}

/**
 * The calls that TAKE THE LOCK, which is what these tests are about.
 *
 * Not "every raw query", which is what this used to count. `[K6]`'s merge gate reads committed
 * facts inside the same closure — the accepted checkpoint, the task's revision, a landed receipt —
 * and those are reads, not locks. Counting them as lock calls would make this spec fail for a
 * change that did not touch the fence, and, worse, would pass a change that took a SECOND
 * `FOR UPDATE` as long as it removed a read somewhere else.
 */
function locks(calls: unknown[][]): unknown[][] {
  return calls.filter((call) => /FOR UPDATE/.test(sql(call)));
}

test('merge queueing reads and writes the Session under one owner-scoped FOR UPDATE lock', async () => {
  const h = harness();

  assert.deepEqual(await h.service.mergeToMain(OWNER_ID, SESSION_ID), { ok: true });

  const taken = locks(h.lockCalls);
  assert.equal(taken.length, 1);
  assert.match(sql(taken[0]), /FROM "session"/);
  assert.match(sql(taken[0]), /"owner_id"/);
  assert.deepEqual(taken[0].slice(1), [SESSION_ID, OWNER_ID]);
  assert.equal(h.writes.length, 1);
  const data = (h.writes[0] as { data: Record<string, unknown> }).data;
  assert.equal(data.mergeStatus, 'pending');
  assert.match(
    data.mergeOperationId as string,
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
  );
  assert.equal(data.mergeOperationOwner, null);
  assert.deepEqual(h.workspaceWrites, []);
});

const candidate: MergeRecovery = {
  code: 'READY', targetBranch: 'develop', previewId: 'reviewed',
  sourceSha: 'a'.repeat(40), localSha: 'b'.repeat(40), remoteSha: 'c'.repeat(40),
  candidateSha: 'd'.repeat(40), candidateTreeSha: 'e'.repeat(40), patch: 'full diff',
  check: { status: 'unconfigured' },
};

test('recovery refuses stale approval, failed checks, and an unsupported runner without queueing', async (t) => {
  for (const tc of [
    { name: 'stale preview', recovery: candidate, previewId: 'older', capabilities: [SESSION_MERGE_RECOVERY_V1] },
    { name: 'failed check', recovery: { ...candidate, code: 'CHECK_FAILED' }, previewId: 'reviewed', capabilities: [SESSION_MERGE_RECOVERY_V1] },
    { name: 'old runner', recovery: candidate, previewId: 'reviewed', capabilities: [] },
  ]) {
    await t.test(tc.name, async () => {
      const h = harness({ mergeRecovery: tc.recovery }, tc.capabilities);
      await assert.rejects(() => h.service.mergeToMain(OWNER_ID, SESSION_ID, 'develop', undefined,
        { recoveryAction: 'apply', previewId: tc.previewId }), ConflictException);
      assert.deepEqual(h.writes, []);
    });
  }
});

test('applying a recovery keeps its frozen checkpoint and exact target under the existing fence', async () => {
  const h = harness({ mergeRecovery: candidate, mergeCheckpointId: 'frozen-checkpoint' });
  await h.service.mergeToMain(OWNER_ID, SESSION_ID, undefined, undefined,
    { recoveryAction: 'apply', previewId: 'reviewed' });
  const data = (h.writes[0] as { data: Record<string, unknown> }).data;
  assert.equal(data.mergeTarget, 'develop');
  assert.equal(data.mergeCheckpointId, 'frozen-checkpoint');
  assert.equal(data.mergeRecoveryAction, 'apply');
  assert.equal(data.mergeOperationOwner, null);
  assert.equal('mergeRecovery' in data, false, 'approved candidate must not be cleared');
});

test('read-only preview keeps the previous landing projections', async () => {
  const h = harness({ branchMerged: true, mergedSourceSha: candidate.sourceSha, mergedAt: new Date() });
  await h.service.mergeToMain(OWNER_ID, SESSION_ID, 'develop', undefined, { recoveryAction: 'preview' });
  const data = (h.writes[0] as { data: Record<string, unknown> }).data;
  for (const field of ['mergedAt', 'mergedSourceSha', 'branchMerged']) assert.equal(field in data, false);
});

test('local sync preserves landed projections and cannot be used for a candidate that never landed', async () => {
  const h = harness({ mergeRecovery: { ...candidate, code: 'LOCAL_SYNC_PENDING' } });
  await h.service.mergeToMain(OWNER_ID, SESSION_ID, undefined, undefined,
    { recoveryAction: 'sync-local', previewId: 'reviewed' });
  const data = (h.writes[0] as { data: Record<string, unknown> }).data;
  for (const field of ['mergedAt', 'mergedSourceSha', 'branchMerged']) assert.equal(field in data, false);
  const unlanded = harness({ mergeRecovery: candidate });
  await assert.rejects(() => unlanded.service.mergeToMain(OWNER_ID, SESSION_ID, undefined, undefined,
    { recoveryAction: 'sync-local', previewId: 'reviewed' }), ConflictException);
  assert.deepEqual(unlanded.writes, []);
});

for (const tc of [
  { name: 'PENDING session', overrides: { turnState: 'QUEUED', status: RunStatus.PENDING } },
  { name: 'RUNNING session', overrides: { turnState: 'IN_FLIGHT', status: RunStatus.RUNNING } },
  {
    name: 'ending idle session',
    overrides: { status: RunStatus.AWAITING_INPUT, cancelRequestedAt: new Date() },
  },
] as const) {
  test(`merge queueing rejects ${tc.name}`, async () => {
    const h = harness(tc.overrides);

    await assert.rejects(
      () => h.service.mergeToMain(OWNER_ID, SESSION_ID),
      (error: unknown) =>
        error instanceof ConflictException &&
        error.message === 'wait for the current turn to finish before merging',
    );

    assert.equal(locks(h.lockCalls).length, 1);
    assert.deepEqual(h.writes, []);
  });
}

for (const status of [
  RunStatus.AWAITING_INPUT,
  RunStatus.SUCCEEDED,
  RunStatus.FAILED,
  RunStatus.CANCELLED,
]) {
  test(`merge queueing is allowed from ${status}`, async () => {
    const h = harness({
      status,
      // Terminal cancel intent is historical and must not look like a live
      // checkout that is currently ending.
      ...(status === RunStatus.AWAITING_INPUT ? {} : { cancelRequestedAt: new Date() }),
    });

    await assert.doesNotReject(() => h.service.mergeToMain(OWNER_ID, SESSION_ID));

    assert.equal(locks(h.lockCalls).length, 1);
    assert.equal(h.writes.length, 1);
    assert.equal(
      (h.writes[0] as { data: Record<string, unknown> }).data.mergeStatus,
      'pending',
    );
  });
}

test('a queued merge wakes its runner once the queue has committed', async () => {
  const h = harness();

  await h.service.mergeToMain(OWNER_ID, SESSION_ID);

  assert.deepEqual(h.order, ['commit', 'wake runner-1']);
});

test('a merge request that queued nothing wakes no runner', async () => {
  const pending = harness({ mergeStatus: 'pending', mergeOperationId: 'operation-1' });
  await pending.service.mergeToMain(OWNER_ID, SESSION_ID);
  const running = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING });
  await assert.rejects(() => running.service.mergeToMain(OWNER_ID, SESSION_ID));

  assert.deepEqual(pending.order, ['commit']);
  assert.deepEqual(running.order, []);
});

test('merge queueing cannot overlap a runner-claimed commit', async () => {
  const h = harness({
    commitStatus: 'pending',
    commitOperationOwner: OPERATION_OWNER,
  });

  await assert.rejects(
    () => h.service.mergeToMain(OWNER_ID, SESSION_ID),
    (error: unknown) =>
      error instanceof ConflictException &&
      error.message === 'wait for the pending worktree commit to finish',
  );

  assert.equal(locks(h.lockCalls).length, 1);
  assert.deepEqual(h.writes, []);
});

const dataOf = (write: unknown) => (write as { data: Record<string, unknown> }).data;

test('a session merging itself during its own turn is kept for the turn\'s end, not refused', async () => {
  const h = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING });

  const answer = await h.service.mergeToMain(OWNER_ID, SESSION_ID, 'develop', undefined,
    { requestedBy: 'AGENT', selfRequest: true });

  assert.equal((answer as { mergeAfterTurn?: boolean }).mergeAfterTurn, true);
  assert.equal(h.writes.length, 1);
  const data = dataOf(h.writes[0]);
  assert.ok(data.mergeAfterTurnAt instanceof Date);
  assert.equal(data.mergeAfterTurnTarget, 'develop');
  assert.equal('mergeStatus' in data, false, 'nothing is queued while the turn runs');
  assert.deepEqual(h.order, ['commit', 'published']);
});

test('a session merging itself with waitSeconds is answered at once, without waiting on its own turn', async () => {
  const h = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING });

  const answer = await h.service.mergeToMain(OWNER_ID, SESSION_ID, undefined, 60,
    { requestedBy: 'AGENT', selfRequest: true }) as { outcome: string; receiptAbsentReason: string };

  assert.equal(answer.outcome, 'AFTER_TURN');
  assert.equal(answer.receiptAbsentReason, 'MERGE_AFTER_TURN');
});

test('another caller is still told to wait for the turn', async () => {
  const h = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING });
  await assert.rejects(
    () => h.service.mergeToMain(OWNER_ID, SESSION_ID, undefined, undefined, { requestedBy: 'AGENT' }),
    ConflictException,
  );
  assert.deepEqual(h.writes, []);
});

test('on a runner that merges beside a turn, a merge mid-turn is queued at once, whoever asks', async () => {
  for (const options of [{ requestedBy: 'AGENT' as const, selfRequest: true }, { requestedBy: 'AGENT' as const }, {}]) {
    const h = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING }, [SESSION_MERGE_RECOVERY_V1, SESSION_MERGE_BESIDE_TURN_V1]);

    const answer = await h.service.mergeToMain(OWNER_ID, SESSION_ID, 'develop', undefined, options);

    assert.equal((answer as { mergeAfterTurn?: boolean }).mergeAfterTurn, undefined, JSON.stringify(options));
    assert.equal(h.writes.length, 1);
    const data = dataOf(h.writes[0]);
    assert.equal(data.mergeStatus, 'pending', 'the merge is queued while the turn runs');
    assert.equal(data.mergeAfterTurnAt, null, 'nothing is kept for the turn\'s end');
    assert.deepEqual(h.order, ['commit', 'wake runner-1']);
  }
});

test('a merge that queues clears a merge kept for the turn\'s end', async () => {
  const h = harness({ mergeAfterTurnAt: new Date(), mergeAfterTurnTarget: 'develop' });
  await h.service.mergeToMain(OWNER_ID, SESSION_ID);
  const data = dataOf(h.writes[0]);
  assert.equal(data.mergeStatus, 'pending');
  assert.equal(data.mergeAfterTurnAt, null);
  assert.equal(data.mergeAfterTurnTarget, null);
});

test('the end of the turn queues the merge the session asked for, at the target it named', async () => {
  const h = harness({ mergeAfterTurnAt: new Date(), mergeAfterTurnTarget: 'develop' });

  assert.equal(await h.service.mergeAfterOwnTurn(SESSION_ID), 'QUEUED');

  assert.equal(h.writes.length, 1);
  const data = dataOf(h.writes[0]);
  assert.equal(data.mergeStatus, 'pending');
  assert.equal(data.mergeTarget, 'develop');
  assert.equal(data.mergeRequestedBy, 'AGENT');
  assert.equal(data.mergeAfterTurnAt, null);
  assert.deepEqual(h.order, ['commit', 'wake runner-1', 'published']);
});

test('the end of a turn with nothing owed, or with another turn already running, writes nothing', async () => {
  const none = harness();
  assert.equal(await none.service.mergeAfterOwnTurn(SESSION_ID), 'NOTHING_OWED');
  assert.deepEqual(none.writes, []);

  const running = harness({ turnState: 'IN_FLIGHT', status: RunStatus.RUNNING, mergeAfterTurnAt: new Date() });
  assert.equal(await running.service.mergeAfterOwnTurn(SESSION_ID), 'DEFERRED');
  assert.deepEqual(running.writes, []);
});

for (const status of [RunStatus.FAILED, RunStatus.CANCELLED]) {
  test(`a session that ended ${status} does not merge on the word of the turn that asked`, async () => {
    const h = harness({ status, mergeAfterTurnAt: new Date() });
    assert.equal(await h.service.mergeAfterOwnTurn(SESSION_ID), 'DROPPED');
    assert.equal(h.writes.length, 1);
    assert.deepEqual(dataOf(h.writes[0]), { mergeAfterTurnAt: null, mergeAfterTurnTarget: null });
  });
}

test('a merge kept for the turn\'s end that is refused then says so on the session', async () => {
  const h = harness({ assignedRunnerId: null, mergeAfterTurnAt: new Date() });
  assert.equal(await h.service.mergeAfterOwnTurn(SESSION_ID), 'REFUSED');
  assert.equal(h.writes.length, 1);
  const data = dataOf(h.writes[0]);
  assert.equal(data.mergeStatus, 'error');
  assert.equal(data.mergeError, 'no runner is associated with this session');
  assert.equal(data.mergeAfterTurnAt, null);
});

test('a turn that failed or was stopped drops the merge it asked for, though the session is idle again', async () => {
  const h = harness({ mergeAfterTurnAt: new Date() });
  assert.equal(await h.service.mergeAfterOwnTurn(SESSION_ID, false), 'DROPPED');
  assert.equal(h.writes.length, 1);
  assert.deepEqual(dataOf(h.writes[0]), { mergeAfterTurnAt: null, mergeAfterTurnTarget: null });
});
