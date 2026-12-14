import assert from 'node:assert/strict';
import { test } from 'node:test';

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
    dueMappings: async () => ids(),
    reconcile: async (id: string) =>
      handler(id, (kind, cleared) => {
        manager.onTransientWait?.(id, kind, cleared);
      }),
  };
  return manager as unknown as ManagedRunnerManager;
}

const waitUntil = async (cond: () => boolean, timeoutMs = 2_000): Promise<void> => {
  const deadline = Date.now() + timeoutMs;
  while (!cond()) {
    if (Date.now() > deadline) throw new Error('timed out waiting for condition');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
};

test('transient provisioning/starting wait triggers bounded exponential fast re-kick then falls back to steady-state interval', async () => {
  let passes = 0;
  const passTimes: number[] = [];
  const start = Date.now();
  const manager = fakeManager(async (_id, emitTransient) => {
    passes += 1;
    passTimes.push(Date.now() - start);
    emitTransient('PVC_UNBOUND');
    return 'WAITING';
  });
  // Steady-state interval is 60s; fast re-kick starts at 15ms and caps at 120ms window:
  // delays: 15ms (total 15), 30ms (total 45), 60ms (total 105); next 120ms exceeds 120ms window -> falls back to 60s.
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, {
    fastRekickBaseMs: 15,
    fastRekickMaxWindowMs: 120,
  });
  worker.start();
  try {
    await waitUntil(() => passes >= 4);
    // Wait long enough that a 5th fast kick would have fired if uncapped (120ms would have fired; steady state is 60s).
    await new Promise((resolve) => setTimeout(resolve, 160));
    assert.equal(passes, 4, `expected 1 initial pass + 3 bounded fast re-kicks (15/30/60ms), got ${passes} at ${passTimes.join(', ')}ms`);
  } finally {
    await worker.stop();
  }
});

test('advancing from one transient wait kind to another resets the fast re-kick backoff', async () => {
  const stages: TransientWaitKind[] = [
    'PVC_UNBOUND',
    'PVC_UNBOUND',
    'PV_UNREADABLE',
    'INSTANCE_REMOVING',
    'AWAITING_RUNNING',
    'AWAITING_HEARTBEAT',
  ];
  let idx = 0;
  let reachedReady = false;
  const manager = fakeManager(async (_id, emitTransient) => {
    if (idx < stages.length) {
      emitTransient(stages[idx++]);
      return 'WAITING';
    }
    reachedReady = true;
    return 'READY';
  });
  // With a 60s steady-state interval, reaching READY across all 6 transient stages only finishes quickly if each stage fast-kicks.
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, {
    fastRekickBaseMs: 10,
    fastRekickMaxWindowMs: 80,
  });
  const started = Date.now();
  worker.start();
  try {
    await waitUntil(() => reachedReady);
    assert.ok(Date.now() - started < 1_000, 'all transient stages finished well under the 60s poll interval');
    const passesAtReady = idx;
    // Once READY, steady-state 60s polling resumes: no more fast passes fire.
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(idx, passesAtReady);
  } finally {
    await worker.stop();
  }
});

test('steady-state outcomes (READY, SLEEPING, FAILED, non-transient WAITING) keep steady-state pollIntervalSeconds', async () => {
  for (const outcome of ['READY', 'SLEEPING', 'FAILED', 'WAITING'] as const) {
    let passes = 0;
    const manager = fakeManager(async () => {
      passes += 1;
      return outcome;
    });
    const worker = new ManagedRunnerWorker(manager, 60_000, quiet, {
      fastRekickBaseMs: 10,
      fastRekickMaxWindowMs: 100,
    });
    worker.start();
    try {
      await waitUntil(() => passes >= 1);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(passes, 1, `${outcome} without transientWait must not fast re-kick`);
    } finally {
      await worker.stop();
    }
  }
});

test('kickAfter shortens a long timer without delaying an earlier one, and explicit kick preempts it', async () => {
  let passes = 0;
  let releaseFirstPass: (() => void) | undefined;
  const firstPassHold = new Promise<void>((resolve) => {
    releaseFirstPass = resolve;
  });
  const manager = fakeManager(async (_id, emitTransient) => {
    passes += 1;
    if (passes === 1) {
      await firstPassHold;
      emitTransient('AWAITING_HEARTBEAT');
      return 'WAITING';
    }
    return 'READY';
  });
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, {
    fastRekickBaseMs: 5_000,
    fastRekickMaxWindowMs: 10_000,
  });
  worker.start();
  try {
    await waitUntil(() => passes === 1);
    // An explicit kick() arriving mid-pass must win over a 5s transient wait delay.
    worker.kick();
    releaseFirstPass!();
    const t0 = Date.now();
    await waitUntil(() => passes >= 2);
    assert.ok(Date.now() - t0 < 200, 'explicit kick() ran immediately instead of waiting 5s');

    // Now sitting on a 60s steady-state timer: kickAfter(20) shortens it, and a later kickAfter(5000) does not delay it.
    const t1 = Date.now();
    worker.kickAfter(20);
    worker.kickAfter(5_000);
    await waitUntil(() => passes >= 3);
    assert.ok(Date.now() - t1 < 200, 'kickAfter(20) fired promptly without being delayed by kickAfter(5000)');
  } finally {
    await worker.stop();
  }
});

// ---- the PVC-Bound re-kick: clearance probes ------------------------------------------------------------------

test('a volume wait whose PVC binds is reconciled at once, not at the next poll or fast re-kick', async () => {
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
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 10 });
  worker.start();
  try {
    await waitUntil(() => outcomes.length === 1);
    await waitUntil(() => probes >= 3);
    assert.deepEqual(outcomes, ['WAITING'], 'nothing reconciles the waiting mapping while its PVC is unbound');
    const boundAt = Date.now();
    bound = true;
    await waitUntil(() => outcomes.length >= 2, 1_000);
    const took = Date.now() - boundAt;
    assert.equal(outcomes[1], 'POD_CREATED');
    assert.ok(took < 500, `the mapping was driven ${took} ms after its PVC bound, against a 60 s poll`);
    const asked = probes;
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(probes, asked, 'a cleared wait is asked no more');
  } finally {
    await worker.stop();
  }
});

test('a wait that clears while a long pass goes round is driven between two of its mappings', async () => {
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
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  worker.start();
  try {
    await waitUntil(() => order.includes('slow-1'));
    bound = true;
    // The probe sees it bound while slow-1 still holds the pass.
    await new Promise((resolve) => setTimeout(resolve, 40));
    releaseSlow();
    await waitUntil(() => order.length >= 5);
    assert.deepEqual(order, ['new', 'slow-1', 'new', 'ready-2', 'ready-3'], 'the cleared mapping goes before the rest of the pass');
  } finally {
    await worker.stop();
  }
});

test('a wait that never clears is asked for its window only, a re-reported wait does not reopen it, and stop() ends the asking', async () => {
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
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5, clearanceWindowMs: 60 });
  worker.start();
  try {
    await waitUntil(() => passes === 1);
    await new Promise((resolve) => setTimeout(resolve, 150));
    const asked = probes;
    assert.ok(asked >= 2 && asked <= 14, `asked ${asked} times in a 60 ms window at 5 ms`);
    // Each pass reports the same wait again; its window stays closed.
    worker.kick();
    await waitUntil(() => passes === 2);
    worker.kick();
    await waitUntil(() => passes === 3);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(probes, asked, 'the same wait, reported again, is not asked again');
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
  const stopped = new ManagedRunnerWorker(other, 60_000, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  stopped.start();
  await waitUntil(() => late >= 1);
  await stopped.stop();
  const atStop = late;
  await new Promise((resolve) => setTimeout(resolve, 40));
  assert.ok(late <= atStop + 1, 'at most the round in flight finishes after stop()');
});

test('a mapping that goes on to another wait is no longer asked about the volume', async () => {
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
  const worker = new ManagedRunnerWorker(manager, 60_000, quiet, { fastRekickBaseMs: 60_000, clearanceProbeMs: 5 });
  worker.start();
  try {
    await waitUntil(() => probes >= 1);
    // The next pass finds it bound by itself (the poll, or an owner's kick) and it now waits for its Pod.
    worker.kick();
    await waitUntil(() => stage === 2);
    const asked = probes;
    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.ok(probes <= asked + 1, 'the volume probe ended once the mapping reported another wait');
  } finally {
    await worker.stop();
  }
});
