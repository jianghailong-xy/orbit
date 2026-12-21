import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';

import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import type { ManagedRunnerManager, ReconcileOutcome, TransientWaitClearance, TransientWaitKind } from './managed-runner-manager';
import { ManagedRunnerWorker } from './managed-runner-worker';

const quiet = { error: () => undefined };

function fakeManager(
  handler: (id: string, emitTransient: (kind: TransientWaitKind, cleared?: TransientWaitClearance) => void) => Promise<ReconcileOutcome>,
  ids: () => string[] = () => ['m-1'],
) {
  const manager = {
    backend: { location: { clusterKey: 'k', namespace: 'ns' } },
    onTransientWait: undefined as ((mappingId: string, kind: TransientWaitKind, cleared?: TransientWaitClearance) => void) | undefined,
    sweepDemand: async () => 0,
    releaseAbandonedStopReports: async () => 0,
    dueMappings: async () => ids(),
    reconcile: async (id: string) =>
      handler(id, (kind, cleared) => {
        manager.onTransientWait?.(id, kind, cleared);
      }),
  };
  return manager as unknown as ManagedRunnerManager;
}

/** The interval a pass falls back to when nothing asks for one sooner. */
const STEADY_MS = 60_000;

/**
 * The clock of one test: setTimeout and Date stand still until the test moves them, so what a pass, a re-kick or a
 * probe is due at does not depend on how fast the host runs.
 */
function handClock(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 0 });
  /** Lets everything already due run, up to where the test itself holds a pass. */
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
  /** Moves the clock by `ms` in one step, then lets what came due run. */
  const jump = async (ms: number): Promise<void> => {
    t.mock.timers.tick(ms);
    await settle();
  };
  return {
    now: () => Date.now(),
    settle,
    jump,
    /** Moves the clock by `ms`, a millisecond at a time, so a timer that one callback sets fires on its own time. */
    run: async (ms: number): Promise<void> => {
      for (let i = 0; i < ms; i++) await jump(1);
    },
  };
}

test('transient provisioning/starting wait triggers bounded exponential fast re-kick then falls back to steady-state interval', async (t) => {
  const clock = handClock(t);
  const passTimes: number[] = [];
  const manager = fakeManager(async (_id, emitTransient) => {
    passTimes.push(clock.now());
    emitTransient('PVC_UNBOUND');
    return 'WAITING';
  });
  // Fast re-kick starts at 15ms and has a 120ms window:
  // delays: 15ms (total 15), 30ms (total 45), 60ms (total 105); next 120ms exceeds 120ms window -> falls back to 60s.
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, {
    fastRekickBaseMs: 15,
    fastRekickMaxWindowMs: 120,
  });
  worker.start();
  try {
    await clock.settle();
    // Past 105 + 120 ms, when a 5th fast pass would have fired if uncapped.
    await clock.run(300);
    assert.deepEqual(passTimes, [0, 15, 45, 105], '1 initial pass + 3 bounded fast re-kicks (15/30/60ms)');
    // The next pass is the steady-state one, an interval after the last, and a wait past its window gets no fast one again.
    await clock.jump(105 + STEADY_MS - clock.now() - 1);
    assert.equal(passTimes.length, 4, 'nothing passes before the steady-state interval is over');
    await clock.jump(1);
    await clock.run(300);
    assert.deepEqual(passTimes, [0, 15, 45, 105, 105 + STEADY_MS]);
  } finally {
    await worker.stop();
  }
});

test('advancing from one transient wait kind to another resets the fast re-kick backoff', async (t) => {
  const clock = handClock(t);
  const stages: TransientWaitKind[] = [
    'PVC_UNBOUND',
    'PVC_UNBOUND',
    'PV_UNREADABLE',
    'INSTANCE_REMOVING',
    'AWAITING_RUNNING',
    'AWAITING_HEARTBEAT',
  ];
  const passTimes: number[] = [];
  const manager = fakeManager(async (_id, emitTransient) => {
    const stage = stages[passTimes.length];
    passTimes.push(clock.now());
    if (!stage) return 'READY';
    emitTransient(stage);
    return 'WAITING';
  });
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, {
    fastRekickBaseMs: 10,
    fastRekickMaxWindowMs: 80,
  });
  worker.start();
  try {
    await clock.settle();
    await clock.run(300);
    // The second PVC_UNBOUND doubles its delay to 20ms; each new kind starts over at 10ms. The last pass is READY, and
    // steady-state polling resumes after it: no more fast passes fire.
    assert.deepEqual(passTimes, [0, 10, 30, 40, 50, 60, 70]);
  } finally {
    await worker.stop();
  }
});

test('steady-state outcomes (READY, SLEEPING, FAILED, non-transient WAITING) keep steady-state pollIntervalSeconds', async (t) => {
  const clock = handClock(t);
  for (const outcome of ['READY', 'SLEEPING', 'FAILED', 'WAITING'] as const) {
    let passes = 0;
    const manager = fakeManager(async () => {
      passes += 1;
      return outcome;
    });
    const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, {
      fastRekickBaseMs: 10,
      fastRekickMaxWindowMs: 100,
    });
    worker.start();
    try {
      await clock.settle();
      assert.equal(passes, 1);
      await clock.jump(STEADY_MS - 1);
      assert.equal(passes, 1, `${outcome} without transientWait must not fast re-kick`);
      await clock.jump(1);
      assert.equal(passes, 2, `${outcome} is polled again after the steady-state interval`);
    } finally {
      await worker.stop();
    }
  }
});

test('kickAfter shortens a long timer without delaying an earlier one, and explicit kick preempts it', async (t) => {
  const clock = handClock(t);
  const passTimes: number[] = [];
  let releaseFirstPass: (() => void) | undefined;
  const firstPassHold = new Promise<void>((resolve) => {
    releaseFirstPass = resolve;
  });
  const manager = fakeManager(async (_id, emitTransient) => {
    passTimes.push(clock.now());
    if (passTimes.length === 1) {
      await firstPassHold;
      emitTransient('AWAITING_HEARTBEAT');
      return 'WAITING';
    }
    return 'READY';
  });
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, {
    fastRekickBaseMs: 5_000,
    fastRekickMaxWindowMs: 10_000,
  });
  worker.start();
  try {
    await clock.settle();
    assert.deepEqual(passTimes, [0]);
    // An explicit kick() arriving mid-pass must win over a 5s transient wait delay.
    worker.kick();
    releaseFirstPass!();
    await clock.settle();
    await clock.jump(1); // the shortest delay a timer has
    assert.deepEqual(passTimes, [0, 1], 'explicit kick() ran immediately instead of waiting 5s');

    // Now sitting on a 60s steady-state timer: kickAfter(20) shortens it, and a later kickAfter(5000) does not delay it.
    worker.kickAfter(20);
    worker.kickAfter(5_000);
    await clock.run(100);
    assert.deepEqual(passTimes, [0, 1, 21], 'kickAfter(20) fired on time without being delayed by kickAfter(5000)');
  } finally {
    await worker.stop();
  }
});

// ---- the PVC-Bound re-kick: clearance probes ------------------------------------------------------------------

test('a volume wait whose PVC binds is reconciled at once, not at the next poll or fast re-kick', async (t) => {
  const clock = handClock(t);
  let bound = false;
  let probes = 0;
  const outcomes: string[] = [];
  const manager = fakeManager(async (_id, emitTransient) => {
    if (bound) {
      outcomes.push('POD_CREATED');
      return 'WAITING';
    }
    emitTransient('PVC_UNBOUND', async () => {
      probes += 1;
      // The first read fails, as a Kubernetes blip would: no answer is not an answer, and it is asked again.
      if (probes === 1) throw new Error('injected: the API server did not answer');
      return bound;
    });
    outcomes.push('WAITING');
    return 'WAITING';
  });
  // A 60 s poll and no fast re-kick (its first delay is not below the interval): only the probe can drive it on.
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 10 });
  worker.start();
  try {
    await clock.settle();
    await clock.run(35);
    assert.equal(probes, 3, 'asked every 10 ms, the failed read included');
    assert.deepEqual(outcomes, ['WAITING'], 'nothing reconciles the waiting mapping while its PVC is unbound');
    bound = true;
    await clock.run(5);
    assert.equal(probes, 4);
    // First expedited, then once more as one of the due mappings of the pass that started.
    assert.deepEqual(outcomes.slice(0, 2), ['WAITING', 'POD_CREATED'], 'the mapping is driven by the very probe that finds its PVC bound');
    await clock.run(60);
    assert.equal(probes, 4, 'a cleared wait is asked no more');
  } finally {
    await worker.stop();
  }
});

test('a wait that clears while a long pass goes round is driven between two of its mappings', async (t) => {
  const clock = handClock(t);
  let bound = false;
  const order: string[] = [];
  let releaseSlow!: () => void;
  const slowHeld = new Promise<void>((resolve) => {
    releaseSlow = resolve;
  });
  let pass = 0;
  const manager = fakeManager(
    async (id, emitTransient) => {
      order.push(id);
      if (id === 'slow-1') await slowHeld;
      if (id === 'new' && !bound) emitTransient('PVC_UNBOUND', async () => bound);
      return id === 'new' && !bound ? 'WAITING' : 'READY';
    },
    () => {
      pass += 1;
      return pass === 1 ? ['new', 'slow-1', 'ready-2', 'ready-3'] : [];
    },
  );
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  worker.start();
  try {
    await clock.settle();
    assert.deepEqual(order, ['new', 'slow-1']);
    bound = true;
    // The probe sees it bound while slow-1 still holds the pass.
    await clock.run(40);
    assert.deepEqual(order, ['new', 'slow-1']);
    releaseSlow();
    await clock.settle();
    assert.deepEqual(order, ['new', 'slow-1', 'new', 'ready-2', 'ready-3'], 'the cleared mapping goes before the rest of the pass');
  } finally {
    await worker.stop();
  }
});

test('a wait that never clears is asked for its window only, a re-reported wait does not reopen it, and stop() ends the asking', async (t) => {
  const clock = handClock(t);
  let probes = 0;
  let passes = 0;
  const manager = fakeManager(async (_id, emitTransient) => {
    passes += 1;
    emitTransient('PVC_UNBOUND', async () => {
      probes += 1;
      return false;
    });
    return 'WAITING';
  });
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5, clearanceWindowMs: 60 });
  worker.start();
  try {
    await clock.settle();
    await clock.run(150);
    assert.equal(probes, 11, 'asked every 5 ms inside its 60 ms window');
    assert.equal(passes, 1);
    // Each pass reports the same wait again; its window stays closed.
    worker.kick();
    await clock.settle();
    worker.kick();
    await clock.settle();
    assert.equal(passes, 3);
    await clock.run(50);
    assert.equal(probes, 11, 'the same wait, reported again, is not asked again');
  } finally {
    await worker.stop();
  }

  // Asked, then stopped: no probe outlives the worker.
  let late = 0;
  const other = fakeManager(async (_id, emitTransient) => {
    emitTransient('PV_UNREADABLE', async () => {
      late += 1;
      return false;
    });
    return 'WAITING';
  });
  const stopped = new ManagedRunnerWorker(other, STEADY_MS, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  stopped.start();
  await clock.settle();
  await clock.run(5);
  assert.equal(late, 1);
  await stopped.stop();
  await clock.run(40);
  assert.equal(late, 1, 'nothing is asked after stop()');
});

test('a mapping that goes on to another wait is no longer asked about the volume', async (t) => {
  const clock = handClock(t);
  let stage = 0;
  let probes = 0;
  const manager = fakeManager(async (_id, emitTransient) => {
    stage += 1;
    if (stage === 1) {
      emitTransient('PVC_UNBOUND', async () => {
        probes += 1;
        return false;
      });
    } else {
      emitTransient('AWAITING_RUNNING');
    }
    return 'WAITING';
  });
  const worker = new ManagedRunnerWorker(manager, STEADY_MS, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  worker.start();
  try {
    await clock.settle();
    await clock.run(5);
    assert.equal(probes, 1);
    // The next pass finds it bound by itself (the poll, or an owner's kick) and it now waits for its Pod.
    worker.kick();
    await clock.settle();
    assert.equal(stage, 2);
    await clock.run(40);
    assert.equal(probes, 1, 'the volume probe ended once the mapping reported another wait');
  } finally {
    await worker.stop();
  }
});

test('a pass is one timed tick, its items the mappings it reconciled', async () => {
  resetBackgroundLoopMetrics();
  const ticks = () => {
    const { count, items, failed } = loopTicks('managed_runner_worker');
    return { count, items, failed };
  };
  const manager = fakeManager(async (id) => {
    if (id === 'm-2') throw new Error('one mapping that fails is not a failed pass');
    return 'READY';
  }, () => ['m-1', 'm-2', 'm-3']);
  await new ManagedRunnerWorker(manager, STEADY_MS, quiet).drain();
  assert.deepEqual(ticks(), { count: 1, items: 3, failed: 0 });

  (manager as unknown as { dueMappings: () => Promise<string[]> }).dueMappings = async () => {
    throw new Error('the database went away');
  };
  await assert.rejects(new ManagedRunnerWorker(manager, STEADY_MS, quiet).drain(), /the database went away/);
  assert.deepEqual(ticks(), { count: 2, items: 3, failed: 1 });
});
