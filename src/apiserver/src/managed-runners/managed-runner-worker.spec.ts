import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedRunnerManager, ReconcileOutcome, TransientWaitKind } from './managed-runner-manager';
import { ManagedRunnerWorker } from './managed-runner-worker';

const quiet = { error: () => undefined };

function fakeManager(
  handler: (id: string, emitTransient: (kind: TransientWaitKind) => void) => Promise<ReconcileOutcome>,
  ids: () => string[] = () => ['m-1'],
) {
  const manager = {
    backend: { location: { clusterKey: 'k', namespace: 'ns' } },
    onTransientWait: undefined as ((mappingId: string, kind: TransientWaitKind) => void) | undefined,
    sweepDemand: async () => 0,
    dueMappings: async () => ids(),
    reconcile: async (id: string) =>
      handler(id, (kind) => {
        manager.onTransientWait?.(id, kind);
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
