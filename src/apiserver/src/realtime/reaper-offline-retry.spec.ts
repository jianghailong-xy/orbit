import assert from 'node:assert/strict';
import { test } from 'node:test';
import { TaskStatus } from '@prisma/client';
import { RunStatus } from '@orbit/shared';
import { RUNNER_REAP_AFTER_MS, ReaperService } from './reaper.service';
import { writtenWord } from '../test-support/session-word';

const SESSION_ID = '11111111-1111-4111-8111-111111111111';
const RUNNER_ID = '22222222-2222-4222-8222-222222222222';
const TASK_ID = '33333333-3333-4333-8333-333333333333';

/**
 * A RUNNING session whose runner stopped answering heartbeats — a restart, a self-update's
 * drain, a deploy. `task` decides who owns getting the work moving again: nobody at all for a
 * session with no task (kept through the silence), auto-retry on the same session for every task
 * — held for its runner when the task auto-runs, so the scheduler stands aside until that retry is
 * spent (sessions/lost-runner-run.ts), on a managed runner too (owner decision, 2026-12-17). `opts.stop`
 * is the runner row's OFFLINE: a managed runner's manager recorded a stop, whose next generation the held
 * run waits for; a self-hosted runner signed off, and a task that opted into auto-run is the scheduler's alone.
 */
function sweepWithOfflineRunner(task: { autoRunWhenReady: boolean } | null, opts: { managed?: boolean; stop?: boolean } = {}) {
  let claimData: Record<string, unknown> | undefined;
  const taskChanges: string[] = [];
  let taskColumns: Record<string, unknown> = {};
  const tx = {
    // No Agent check is waiting on these runs (projects/criterion-check-ended.ts).
    projectCriterionConfirmation: { findMany: async () => [] },
    session: {
      updateMany: async ({ data }: { data: Record<string, unknown> }) => {
        claimData = data;
        return { count: 1 };
      },
      count: async () => 0,
      // The finish settles a DONE task's delivered identity (§10.5 O-L4 3) from the session's own
      // row; this fixture's task is not DONE, so there is nothing for it to read further.
      findUnique: async () => null,
    },
    // Still silent when the finalize runs, which is what the sweep's snapshot said too. The
    // reaper re-asks here before writing, so this row is what decides these two cases; a runner
    // that had answered by now is reaper-live-runner-fence.spec.ts.
    runner: {
      findUnique: async () => ({
        status: opts.stop ? 'OFFLINE' : 'ONLINE',
        lastHeartbeatAt: new Date(Date.now() - RUNNER_REAP_AFTER_MS - 60_000),
        managedRunner: opts.managed ? { id: 'managed-1' } : null,
      }),
    },
    // `findUnique` is the open-item lookup the failure path makes: this fixture's task is under no
    // project, so no exception item is opened and nothing further is read (contract §4.3).
    task: { updateMany: async () => ({ count: 1 }), findUnique: async () => null },
    $executeRaw: async () => 1,
    // The session lock a bounce of a kept conversation's queue takes (bounceQueuedTurns); it then finds no row here.
    $queryRaw: async () => [],
    conversationTurn: { updateMany: async () => ({ count: 1 }),
      findFirst: async () => null,
      findMany: async () => [],
    },
    // The drain returns any item turn still queued on the conversation it is ending; this one has
    // none (contract §4.4 X-D5).
    projectOpenItemDelivery: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    projectOpenItem: { updateMany: async () => ({ count: 0 }) },
  };
  const prisma = {
    session: {
      findMany: async (args?: { select?: { task?: { select?: Record<string, unknown> } } }) => {
        taskColumns = args?.select?.task?.select ?? {};
        // The joined row carries EXACTLY the columns the sweep asked for, and no others. A
        // decision read off a column nobody selected is a decision read off `undefined`, which
        // in this branch happens to spell the same answer as the rule below — so a fixture that
        // handed over the whole task would let "arms nothing task-bound" pass as "consults the
        // opt-in and finds it set". The two are not the same behaviour and this is where they
        // are told apart.
        const taskRow = task
          ? Object.fromEntries(
              Object.entries({
                status: TaskStatus.IN_PROGRESS,
                autoRunWhenReady: task.autoRunWhenReady,
              }).filter(([column]) => taskColumns[column]),
            )
          : null;
        return [
          {
            id: SESSION_ID,
            taskId: task ? TASK_ID : null,
            assignedRunnerId: RUNNER_ID,
            turnState: 'IN_FLIGHT', status: RunStatus.RUNNING,
            provider: 'claude',
            providerBuiltin: true,
            runtimeSessionId: 'runtime-1',
            lastTurnAt: new Date(),
            cancelRequestedAt: null,
            endReason: null,
            task: taskRow,
            workspace: { provider: 'claude', providerBuiltin: true },
            // Well past the reap line: what the reaper reads as gone.
            assignedRunner: {
              status: opts.stop ? 'OFFLINE' : 'ONLINE',
              lastHeartbeatAt: new Date(Date.now() - RUNNER_REAP_AFTER_MS - 60_000),
              managedRunner: opts.managed ? { id: 'managed-1' } : null,
            },
          },
        ];
      },
    },
    runEvent: { findFirst: async () => null },
    $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx),
  } as never;
  const realtime = {
    requestCancel: () => undefined,
    publish: () => undefined,
    publishTaskChanged: (_sessionId: string, changedTaskId: string) =>
      void taskChanges.push(changedTaskId),
  } as never;
  const service = new ReaperService(prisma, realtime);
  return (service as unknown as { sweep(): Promise<void> })
    .sweep()
    .then(() => ({
      data: claimData as Record<string, unknown> | undefined,
      taskChanges,
      /** Whether the sweep read the opt-in at all — see the fixture's note above. */
      readsAutoRunOptIn: taskColumns.autoRunWhenReady === true,
    }));
}

// A plain conversation is no longer finalized for its runner's silence (unreachable-conversation.ts): its turn goes on on
// the machine, and the session is still there when the runner comes back.
test('keeps a plain conversation through its runner\'s silence', async () => {
  const { data } = await sweepWithOfflineRunner(null);
  assert.equal(data, undefined, 'nothing finalized it');
});

// On an Orbit-managed runner whose manager has recorded no stop, a plain conversation is kept through the silence
// like any other (owner decision, 2026-12-17): the manager issues a next generation only on a proven stop, so while
// it records none there is exactly one instance, and the conversation is still there when the runner comes back.
test('keeps a managed runner\'s conversation through its silence while no stop is recorded', async () => {
  const { data } = await sweepWithOfflineRunner(null, { managed: true });
  assert.equal(data, undefined, 'nothing finalized it');
});

// With a stop recorded — the manager's OFFLINE — it is reaped as before (docs/runner-link-design.md §15.6). Losing
// the runner says nothing about the work, so this is the one finalize the reaper does that AutoRetryService can undo
// by itself once the next generation is up.
test('hands a managed runner\'s conversation to auto-retry once its manager recorded a stop', async () => {
  const { data } = await sweepWithOfflineRunner(null, { managed: true, stop: true });
  assert.equal(writtenWord(data), RunStatus.FAILED);
  assert.ok(data?.retryAt instanceof Date, 'armed, so the next generation resumes it with no one asked');
});

// The reaped run stops being live here, and the runner holding its jobs has been told to tear down
// (cancelRequestedAt, this same write) or is gone. So what it left running goes with it, in the
// same statement — production sessions reaped as `runner offline` were the ones that stayed on the
// list as "Background process running…" over no process at all. Nothing later could retire them:
// the drain's terminal `background_task` is refused once this status has closed event admission,
// and /finalize's backstop is gated on a LIVE row, which this write is what ends.
test('takes the reaped run\'s running work with it', async () => {
  const { data } = await sweepWithOfflineRunner({ autoRunWhenReady: false });
  assert.deepEqual(
    {
      runningBgShells: data?.runningBgShells,
      runningBgJobs: data?.runningBgJobs,
      runningBgJobActivity: data?.runningBgJobActivity,
      runningSubagents: data?.runningSubagents,
    },
    { runningBgShells: [], runningBgJobs: [], runningBgJobActivity: {}, runningSubagents: [] },
  );
});

// An auto-run task's run whose runner has only gone quiet is HELD for that runner (sessions/lost-runner-run.ts): the
// retry armed on this same session, so a returning runner resumes it in its own worktree, and not released, so the task
// keeps its one live session and the scheduler stands aside until that retry is spent. Its task is not reclaimed.
test('holds an auto-running task\'s run for its silent runner, its retry armed on the same session', async () => {
  const { data, taskChanges, readsAutoRunOptIn } = await sweepWithOfflineRunner({
    autoRunWhenReady: true,
  });
  assert.ok(readsAutoRunOptIn, 'the hold is decided from the opt-in, not from having a task');
  assert.equal(writtenWord(data), RunStatus.AWAITING_INPUT, 'held, parked: not released');
  assert.equal(data?.finishedAt, undefined, 'no release written');
  assert.equal(data?.cancelRequestedAt, undefined, 'no end asked');
  assert.ok(data?.retryAt instanceof Date, 'the retry armed on this session');
  assert.equal(data?.runnerLostAt, data?.retryAt, 'runner_lost_at, the clock its retry waits on, written with it');
  assert.equal(data?.lastTurnOutcome, 'FAILED', 'its turn failed');
  assert.match(String(data?.inboxLeaseOwner), /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-/, 'its lease reserved for a claim');
  assert.deepEqual(taskChanges, [], 'the task is not reclaimed: the held run still holds it');
});

// On a managed runner whose manager has recorded no stop, an auto-run task's run is HELD for it like any other
// (owner decision, 2026-12-17): not released, its retry armed on the same session, its task not reclaimed.
test('holds an auto-running task\'s run on a managed runner its manager has not stopped', async () => {
  const { data, taskChanges, readsAutoRunOptIn } = await sweepWithOfflineRunner({
    autoRunWhenReady: true,
  }, { managed: true });
  assert.equal(writtenWord(data), RunStatus.AWAITING_INPUT, 'held, parked: not released');
  assert.ok(readsAutoRunOptIn, 'the hold is decided from the opt-in, not from having a task');
  assert.equal(data?.finishedAt, undefined, 'no release written');
  assert.ok(data?.retryAt instanceof Date, 'the retry armed on this session');
  assert.equal(data?.runnerLostAt, data?.retryAt, 'runner_lost_at, the clock its retry waits on, written with it');
  assert.deepEqual(taskChanges, [], 'the task is not reclaimed: the held run still holds it');
});

// With a stop recorded it is held too: the next generation, on the same volume, resumes the same session however long it
// takes to start.
test('holds an auto-running task\'s run on a managed runner whose manager recorded a stop', async () => {
  const { data, taskChanges } = await sweepWithOfflineRunner({ autoRunWhenReady: true }, { managed: true, stop: true });
  assert.equal(writtenWord(data), RunStatus.AWAITING_INPUT, 'held, parked: not released');
  assert.ok(data?.retryAt instanceof Date, 'the retry armed on this session');
  assert.deepEqual(taskChanges, [], 'the task is not reclaimed: the held run still holds it');
});

// On a runner that signed off the run is released (docs/runner-link-design.md §15.19), and reclaimStalledTask puts the
// task back in the actionable pool, where the scheduler selects it because it opted into auto-run — that IS its retry.
// Arming here too would run the same work from two mechanisms.
test('leaves an auto-running task\'s session on a runner that signed off to the task scheduler', async () => {
  const { data, taskChanges, readsAutoRunOptIn } = await sweepWithOfflineRunner({
    autoRunWhenReady: true,
  }, { stop: true });
  assert.equal(writtenWord(data), RunStatus.FAILED);
  assert.ok(readsAutoRunOptIn, 'the standing-down is decided from the opt-in, not from having a task');
  assert.equal(data?.retryAt, undefined, 'the task going back to OPEN is already the retry');
  assert.deepEqual(taskChanges, [TASK_ID], 'dependents receive the coarse post-commit invalidation');
});

// ...and the same reclaim releases NOTHING when the task did not opt in: all three auto-run
// candidate scans require `t.auto_run_when_ready = true` (tasks.service.ts AUTO_RUN_READY_SQL,
// PROJECT_INDEPENDENT_READY_SQL, AUTO_RUN_RETRY_CANDIDATE_SQL), so standing down here hands the
// session to a scheduler that will never select it. Two of the four sessions reaped on
// 2026-09-15 were left that way, one of them holding 88 uncommitted lines that only a manual
// patch export saved — the retry the reaper is standing aside FOR has to exist.
test('arms a task-bound session whose task will not auto-run', async () => {
  const { data, taskChanges } = await sweepWithOfflineRunner({ autoRunWhenReady: false });
  assert.equal(writtenWord(data), RunStatus.FAILED);
  assert.ok(
    data?.retryAt instanceof Date,
    'no substitute retry exists, so this session keeps its own — with its worktree and branch',
  );
  assert.deepEqual(taskChanges, [TASK_ID], 'dependents receive the coarse post-commit invalidation');
});
