import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedRunner } from '@prisma/client';

import { managedRunnerReason } from './managed-runner-manager';
import { managedRunnerStatus } from './managed-runner-status';

// The status every client renders, derived from the stored mapping alone: no write, no allocation.

const NOW = new Date('2026-10-07T08:00:00.000Z');
const FRESH = 90_000;

function mapping(change: Partial<ManagedRunner> = {}): ManagedRunner {
  return {
    id: 'm',
    ownerId: 'o',
    seat: 1,
    teamShared: false,
    customName: false,
    assignedToId: null,
    runnerId: 'r',
    defaultWorkspaceId: 'w',
    desiredState: 'RUNNING',
    managementState: 'READY',
    concurrencyCap: null,
    generation: 1,
    revision: 7,
    backend: 'kubernetes',
    clusterKey: 'c',
    namespace: 'n',
    pvcName: 'mr-data-r',
    pvcUid: 'pvc',
    pvUid: 'pv',
    volumeHandle: 'h',
    vmShape: false,
    volumeInitializedAt: null,
    podName: 'mr-r',
    podUid: 'pod',
    nodeName: 'node-a',
    nodeUid: null,
    reservation: null,
    volumeMeasurement: null,
    demandRevision: 0,
    lastDemandAt: null,
    capacityRevision: null,
    drainDemandRevision: null,
    sleepRequestedAt: null,
    stopRequestedAt: null,
    stopAcknowledgedAt: null,
    imageRollTo: null,
    imageOutdatedSince: null,
    currentImageSha: null,
    currentImageVersion: null,
    sizeCpuMillis: null,
    sizeMemoryMiB: null,
    sizeSetBy: null,
    sizeSetAt: null,
    updateRequestedAt: null,
    updateRequestedBy: null,
    updateCompletedAt: null,
    updateInterruptTurns: false,
    initialProvider: null,
    resourceProfileId: 'p',
    resourceOperationId: null,
    resourceOperationKind: null,
    resourceOperationState: null,
    attempt: 0,
    nextAttemptAt: null,
    startupDeadlineAt: null,
    lastError: null,
    fencingReceipt: null,
    leaseHolder: null,
    leaseExpiresAt: null,
    lastRequestKey: null,
    stateEnteredAt: NOW,
    deletedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...change,
  };
}

const beat = (msAgo: number) => ({ status: 'ONLINE' as const, lastHeartbeatAt: new Date(NOW.getTime() - msAgo) });

test('off: enabled false, nothing offered, and a stored mapping is reported as it is without being touched', () => {
  const none = managedRunnerStatus({ enabled: false, available: false, mapping: null, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(none.enabled, false);
  assert.equal(none.managementState, 'NOT_PROVISIONED');
  assert.equal(none.revision, 0);
  assert.equal(none.reason?.code, 'MANAGED_RUNNER_DISABLED');
  assert.deepEqual(none.actions, { canEnsure: false, canWake: false, canSleep: false, canRetry: false, canDelete: false });

  const failed = mapping({ managementState: 'FAILED', lastError: { ...managedRunnerReason('RETRY_EXHAUSTED'), detail: 'x' } });
  const frozen = managedRunnerStatus({ enabled: false, available: false, mapping: failed, runner: beat(1000), now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(frozen.managementState, 'FAILED');
  assert.equal(frozen.reason?.code, 'MANAGED_RUNNER_DISABLED');
  assert.equal(frozen.actions.canRetry, false, 'no action while the switch is off');
});

test('on: NOT_PROVISIONED offers ensure only when the environment is available', () => {
  assert.equal(managedRunnerStatus({ enabled: true, available: true, mapping: null, runner: null, now: NOW, heartbeatFreshMs: FRESH }).actions.canEnsure, true);
  const unavailable = managedRunnerStatus({ enabled: true, available: false, mapping: null, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(unavailable.actions.canEnsure, false);
  assert.equal(unavailable.reason?.code, 'MANAGED_RUNNER_UNAVAILABLE');
});

test('on without a usable environment: that is the reason, before a stored cause, and no next try is promised', () => {
  const restarting = mapping({
    managementState: 'REQUESTED',
    initialProvider: 'claude',
    nextAttemptAt: new Date(NOW.getTime() + 20_000),
    lastError: { ...managedRunnerReason('POD_RESTARTING_STORAGE_FULL'), detail: 'x' },
  });
  const status = managedRunnerStatus({ enabled: true, available: false, mapping: restarting, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(status.reason?.code, 'MANAGED_RUNNER_UNAVAILABLE');
  assert.equal(status.nextAttemptAt, null);
  // With the environment usable, the stored cause is the reason, as before.
  const usable = managedRunnerStatus({ enabled: true, available: true, mapping: restarting, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(usable.reason?.code, 'POD_RESTARTING_STORAGE_FULL');
});

test('usable is READY with a fresh, non-offline heartbeat; a stale one is unusable, not dead', () => {
  const at = (runner: ReturnType<typeof beat> | null, state: ManagedRunner['managementState'] = 'READY') =>
    managedRunnerStatus({ enabled: true, available: true, mapping: mapping({ managementState: state }), runner, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(at(beat(10_000)).usable, true);
  assert.equal(at(beat(10_000)).lastHeartbeatAt, new Date(NOW.getTime() - 10_000).toISOString());
  assert.equal(at(beat(FRESH + 1)).usable, false);
  assert.equal(at(beat(FRESH + 1)).managementState, 'READY');
  assert.equal(at({ status: 'OFFLINE' as never, lastHeartbeatAt: NOW }).usable, false);
  assert.equal(at(beat(10_000), 'STARTING').usable, false);
  assert.equal(at(null).usable, false);
});

test('FAILED offers retry only for a retryable cause, and the operator detail never reaches the client', () => {
  const failed = (code: string) =>
    managedRunnerStatus({
      enabled: true,
      available: true,
      mapping: mapping({ managementState: 'FAILED', lastError: { ...managedRunnerReason(code), detail: 'PVC uid 1234 vs 5678 on node-a' } }),
      runner: null,
      now: NOW,
      heartbeatFreshMs: FRESH,
    });
  assert.equal(failed('RETRY_EXHAUSTED').actions.canRetry, true);
  assert.equal(failed('PVC_CONFLICT').actions.canRetry, false);
  assert.deepEqual(Object.keys(failed('PVC_CONFLICT').reason!).sort(), ['code', 'message', 'retryable']);
  assert.ok(!JSON.stringify(failed('PVC_CONFLICT')).includes('5678'));
});

test('a scheduled retry is announced; a passed one is not', () => {
  const later = new Date(NOW.getTime() + 30_000);
  const backingOff = mapping({ managementState: 'PROVISIONING', nextAttemptAt: later, lastError: managedRunnerReason('TRANSIENT') as never });
  const status = managedRunnerStatus({ enabled: true, available: true, mapping: backingOff, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(status.retryAfter, later.toISOString());
  assert.equal(status.reason?.code, 'TRANSIENT');
  const passed = managedRunnerStatus({ enabled: true, available: true, mapping: backingOff, runner: null, now: new Date(later.getTime() + 1), heartbeatFreshMs: FRESH });
  assert.equal(passed.retryAfter, null);
});

test('an account the server does not give a managed runner is told so and offered no ensure; one with a mapping is not asked', () => {
  const refused = managedRunnerStatus({ enabled: true, available: true, eligible: false, mapping: null, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(refused.managementState, 'NOT_PROVISIONED');
  assert.equal(refused.reason?.code, 'MANAGED_RUNNER_NOT_ELIGIBLE');
  assert.equal(refused.reason?.retryable, false);
  assert.equal(refused.actions.canEnsure, false);
  // Off, the switch is the reason, whatever the decision would say.
  const off = managedRunnerStatus({ enabled: false, available: false, eligible: false, mapping: null, runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(off.reason?.code, 'MANAGED_RUNNER_DISABLED');
  const mapped = managedRunnerStatus({ enabled: true, available: true, eligible: false, mapping: mapping(), runner: beat(1000), now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(mapped.managementState, 'READY');
  assert.equal(mapped.reason, null);
});

test('READY reports the runtime it was found ready with; waiting on model supply says MODEL_UNAVAILABLE and is unusable', () => {
  const ready = managedRunnerStatus({ enabled: true, available: true, mapping: mapping({ initialProvider: 'codex' }), runner: beat(1000), now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(ready.initialProvider, 'codex');
  assert.equal(ready.usable, true);
  const waiting = managedRunnerStatus({
    enabled: true,
    available: true,
    mapping: mapping({ managementState: 'STARTING', lastError: managedRunnerReason('MODEL_UNAVAILABLE') as never }),
    runner: beat(1000),
    now: NOW,
    heartbeatFreshMs: FRESH,
  });
  assert.equal(waiting.managementState, 'STARTING');
  assert.equal(waiting.usable, false);
  assert.equal(waiting.initialProvider, null);
  assert.deepEqual(waiting.reason, managedRunnerReason('MODEL_UNAVAILABLE'));
  assert.equal(
    waiting.reason?.message,
    'The runner is up, but none of its runtimes is signed in and none of your model keys runs on it, so it cannot start a session. ' +
      'Sign one in, or add a model key, from the Machines & models page; it waits for one and becomes ready by itself.',
  );
  assert.equal(waiting.reason?.retryable, true);
  assert.equal(waiting.actions.canRetry, false, 'nothing to retry while it is still waiting');
});

test('a disabled owner: ACCOUNT_DISABLED before any stored cause, nothing offered and nothing usable; off, the switch is the reason', () => {
  const NONE = { canEnsure: false, canWake: false, canSleep: false, canRetry: false, canDelete: false };
  const disabled = (m: ManagedRunner | null, runner: ReturnType<typeof beat> | null = null) =>
    managedRunnerStatus({ enabled: true, available: true, ownerDisabled: true, mapping: m, runner, now: NOW, heartbeatFreshMs: FRESH });
  const none = disabled(null);
  assert.equal(none.managementState, 'NOT_PROVISIONED');
  assert.deepEqual(none.reason, { code: 'ACCOUNT_DISABLED', message: none.reason?.message, retryable: false });
  assert.ok(none.reason?.message.length, 'a sentence a client can show');
  assert.deepEqual(none.actions, NONE);
  for (const [state, stored] of [
    ['READY', null],
    ['SLEEPING', null],
    ['DRAINING', null],
    ['WAITING_CAPACITY', managedRunnerReason('TRANSIENT')],
    ['FAILED', managedRunnerReason('RETRY_EXHAUSTED')],
    ['FENCING', managedRunnerReason('PREDECESSOR_STOP_UNPROVEN')],
  ] as const) {
    const status = disabled(mapping({ managementState: state, lastError: stored as never }), beat(1000));
    assert.equal(status.managementState, state, `${state}: the stored state is reported as it is`);
    assert.equal(status.reason?.code, 'ACCOUNT_DISABLED', `${state}: the account is the reason`);
    assert.equal(status.usable, false, `${state}: not usable`);
    assert.deepEqual(status.actions, NONE, `${state}: no retry, wake or sleep is offered`);
  }
  // Off, management is frozen: the switch is the reason, as for every owner.
  const off = managedRunnerStatus({ enabled: false, available: false, ownerDisabled: true, mapping: mapping(), runner: beat(1000), now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(off.reason?.code, 'MANAGED_RUNNER_DISABLED');
  // Enabled again: an ordinary sleeping runner, which the owner may wake.
  const again = managedRunnerStatus({ enabled: true, available: true, ownerDisabled: false, mapping: mapping({ managementState: 'SLEEPING', desiredState: 'SLEEPING' }), runner: null, now: NOW, heartbeatFreshMs: FRESH });
  assert.equal(again.reason, null);
  assert.equal(again.actions.canWake, true);
});

test('firstSessionProvider: READY names what it was found ready with; before that the owner\'s key while the runner can run it', () => {
  const deepseek = { slug: 'deepseek', engine: 'claude' as const };
  const status = (change: Partial<ManagedRunner>, runner: Parameters<typeof managedRunnerStatus>[0]['runner'], firstSessionKey?: typeof deepseek | null) =>
    managedRunnerStatus({ enabled: true, available: true, mapping: mapping(change), runner, firstSessionKey, now: NOW, heartbeatFreshMs: FRESH });
  const unreported = { status: 'OFFLINE' as const, lastHeartbeatAt: null, engines: null };
  // Without a mapping there is no managed runner to offer a first-session provider.
  assert.equal(managedRunnerStatus({ enabled: true, available: true, mapping: null, runner: null, firstSessionKey: deepseek, now: NOW, heartbeatFreshMs: FRESH }).firstSessionProvider, null);
  // Found ready on a runtime or a key: that, as `initialProvider` says, asleep or awake.
  assert.equal(status({ initialProvider: 'codex' }, beat(1000)).firstSessionProvider, 'codex');
  assert.equal(status({ managementState: 'SLEEPING', initialProvider: 'deepseek' }, null, null).firstSessionProvider, 'deepseek');
  // Waiting for capacity before its first start, the owner's key known: a first session waits on it.
  const waiting = status({ managementState: 'WAITING_CAPACITY', initialProvider: null }, unreported, deepseek);
  assert.equal(waiting.initialProvider, null);
  assert.equal(waiting.firstSessionProvider, 'deepseek');
  // Started and reporting the key's engine: still the key, until READY records it.
  assert.equal(
    status({ managementState: 'STARTING' }, { ...beat(1000), engines: [{ engine: 'claude', installed: true, auth: 'no' }] }, deepseek).firstSessionProvider,
    'deepseek',
  );
  // Reporting no engine the key runs on, or with no key of the owner's own: none.
  const missing = status(
    { managementState: 'STARTING', lastError: managedRunnerReason('MODEL_UNAVAILABLE') as never },
    { ...beat(1000), engines: [{ engine: 'codex', installed: true, auth: 'no' }] },
    deepseek,
  );
  assert.equal(missing.firstSessionProvider, null);
  assert.equal(status({ managementState: 'PROVISIONING' }, unreported, null).firstSessionProvider, null);
  assert.equal(status({ managementState: 'PROVISIONING' }, unreported).firstSessionProvider, null);
});


test('status never exposes a workspace, even for a legacy mapping that still names one', () => {
  for (const defaultWorkspaceId of [null, 'legacy-workspace']) {
    const status = managedRunnerStatus({ enabled: true, available: true, mapping: mapping({ defaultWorkspaceId }), runner: beat(1000), now: NOW, heartbeatFreshMs: FRESH });
    assert.equal(status.workspaceId, null);
    assert.equal(status.runnerId, 'r');
  }
});

test('update: an outdated READY runner names both builds; draining for a roll is updating; otherwise none', () => {
  const outdated = { imageOutdatedSince: NOW, currentImageSha: 'a800ca3973' };
  const status = (change: Partial<ManagedRunner>, version: string | null = 'managed-95884b154f', ownerDisabled = false) =>
    managedRunnerStatus({
      enabled: true, available: true, ownerDisabled, mapping: mapping(change), runner: { ...beat(1000), version }, now: NOW, heartbeatFreshMs: FRESH,
    }).update;
  assert.deepEqual(status(outdated), { running: { sha: '95884b154f' }, current: { sha: 'a800ca3973' }, phase: 'available' });
  assert.deepEqual(status({ ...outdated, managementState: 'DRAINING', imageRollTo: 'sha256:x' })?.phase, 'updating');
  // Draining to sleep, asleep, failed or being provisioned: none.
  for (const managementState of ['DRAINING', 'SLEEPING', 'FAILED', 'PROVISIONING', 'STARTING'] as const) {
    assert.equal(status({ ...outdated, managementState }), undefined, managementState);
  }
  // Nothing recorded, a build the runner does not report, or the same commit abbreviated: none.
  assert.equal(status({}), undefined);
  assert.equal(status(outdated, null), undefined);
  assert.equal(status(outdated, '0.42.0'), undefined);
  assert.equal(status(outdated, 'managed-a800ca3'), undefined);
  assert.equal(status(outdated, 'managed-95884b154f', true), undefined, 'a disabled account is never offered an update');
});

test('update: release versions are compared by version, and managed-<sha> by commit, in every mix', () => {
  const C = 'a800ca3973b1c2d3e4f5a800ca3973b1c2d3e4f5';
  const status = (change: Partial<ManagedRunner>, version: string | null) =>
    managedRunnerStatus({
      enabled: true, available: true, mapping: mapping({ imageOutdatedSince: NOW, currentImageSha: C, ...change }),
      runner: { ...beat(1000), version }, now: NOW, heartbeatFreshMs: FRESH,
    }).update;
  const release = { currentImageVersion: '0.1.261-beta.84' };
  // A release runner against a newer release image: both versions, and the current commit.
  assert.deepEqual(status(release, '0.1.261-beta.83'), {
    running: { sha: '', version: '0.1.261-beta.83' }, current: { sha: C, version: '0.1.261-beta.84' }, phase: 'available',
  });
  // A runner already on the current release: none, whatever the record says of the image.
  assert.equal(status(release, '0.1.261-beta.84'), undefined);
  // An old managed-<sha> runner against a release image: by commit, and the current side keeps its version.
  assert.deepEqual(status(release, 'managed-95884b154f'), {
    running: { sha: '95884b154f' }, current: { sha: C, version: '0.1.261-beta.84' }, phase: 'available',
  });
  // The release image's own commit, reported as managed-<sha>: the same build, none.
  assert.equal(status(release, `managed-${C.slice(0, 10)}`), undefined);
  // A Docker self-host's image built from its checkout (no version label): managed-<sha> against the commit, as before.
  assert.deepEqual(status({ currentImageVersion: null }, 'managed-95884b154f'), {
    running: { sha: '95884b154f' }, current: { sha: C }, phase: 'available',
  });
  assert.equal(status({ currentImageVersion: null }, `managed-${C}`), undefined);
  // A release runner against an image with no version (a rollback to a checkout's build): no commit to compare, none.
  assert.equal(status({ currentImageVersion: null }, '0.1.261-beta.83'), undefined);
  // A version that is neither shape names no build.
  assert.equal(status(release, 'dev'), undefined);
  // Draining for a roll onto the release: updating, with both versions.
  assert.deepEqual(status({ ...release, managementState: 'DRAINING', imageRollTo: 'sha256:x' }, '0.1.261-beta.83')?.running,
    { sha: '', version: '0.1.261-beta.83' });
  assert.equal(status({ ...release, managementState: 'DRAINING', imageRollTo: 'sha256:x' }, '0.1.261-beta.83')?.phase, 'updating');
});

test('update: the owner\'s Update Now reads updating until the next generation is READY', () => {
  const asked = { imageOutdatedSince: NOW, currentImageSha: 'a800ca3973', updateRequestedAt: NOW, updateRequestedBy: 'owner' };
  const status = (change: Partial<ManagedRunner>, version = 'managed-95884b154f') =>
    managedRunnerStatus({ enabled: true, available: true, mapping: mapping(change), runner: { ...beat(1000), version }, now: NOW, heartbeatFreshMs: FRESH }).update;
  for (const managementState of ['READY', 'DRAINING', 'SLEEPING', 'PROVISIONING', 'STARTING'] as const) {
    assert.equal(status({ ...asked, managementState })?.phase, 'updating', managementState);
  }
  assert.equal(status({ ...asked, managementState: 'FAILED' }), undefined, 'a failed runner is not updating');
  // Ended by the next generation's READY: an older outdated record is available again, and the current build is none.
  const done = { ...asked, updateCompletedAt: new Date(NOW.getTime() + 1) };
  assert.equal(status(done)?.phase, 'available');
  assert.equal(status(done, 'managed-a800ca3973'), undefined);
});

test('update: a busy runner\'s Update Now waits for idle where the backend cannot stop it, and says so', () => {
  const asked = { imageOutdatedSince: NOW, currentImageSha: 'a800ca3973', updateRequestedAt: NOW, updateRequestedBy: 'owner', updateInterruptTurns: true };
  const status = (change: Partial<ManagedRunner>, stopsInstances?: boolean) =>
    managedRunnerStatus({
      enabled: true, available: true, mapping: mapping(change), runner: { ...beat(1000), version: 'managed-95884b154f' },
      now: NOW, heartbeatFreshMs: FRESH, stopsInstances,
    }).update;
  // Kubernetes: READY, it waits for the runner to be idle.
  assert.deepEqual(status(asked, false), { running: { sha: '95884b154f' }, current: { sha: 'a800ca3973' }, phase: 'updating', waitsForIdle: true });
  // Draining or on its way up, it no longer waits.
  for (const managementState of ['DRAINING', 'SLEEPING', 'REQUESTED', 'STARTING'] as const) {
    assert.equal(status({ ...asked, managementState, imageRollTo: 'registry.invalid/next' }, false)?.waitsForIdle, undefined, managementState);
  }
  // Docker stops it; an idle runner's request never waited; a server that cannot tell says nothing.
  assert.equal(status(asked, true)?.waitsForIdle, undefined);
  assert.equal(status({ ...asked, updateInterruptTurns: false }, false)?.waitsForIdle, undefined);
  assert.equal(status(asked)?.waitsForIdle, undefined);
  // Not in progress: nothing to wait for.
  assert.equal(status({ ...asked, updateCompletedAt: new Date(NOW.getTime() + 1) }, false)?.waitsForIdle, undefined);
});

test('resize: a running runner built at another size says what its drain waits for; asleep or at its size, nothing', () => {
  const standard = { cpuMillis: 2000, memoryMiB: 4096 };
  const compute = (size?: { cpuMillis: number; memoryMiB: number }) => ({
    version: 1, pool: 'p', storage: null,
    compute: { cpuMillis: 1000, memoryBytes: 2 ** 31, ephemeralBytes: 0, pods: 1, attachments: 1, activeUsers: 1, reservedAt: NOW.toISOString(), generation: 1, ...(size ? { size } : {}) },
  });
  const sized = { sizeCpuMillis: 4000, sizeMemoryMiB: 8192, sizeSetBy: 'a', sizeSetAt: NOW };
  const hold = (runningSessions = 0, backgroundJobs = 0, queuedSessions = 0, idle = false) => ({ runningSessions, queuedSessions, backgroundJobs, idle });
  const status = (change: Partial<ManagedRunner>, resizeHold = hold()) => managedRunnerStatus({
    enabled: true, available: true, mapping: mapping(change), runner: beat(1_000), now: NOW, heartbeatFreshMs: FRESH, standardSize: standard, resizeHold,
  });

  // Built at the profile's size (a share from before sizes records none), now sized: waiting, then restarting.
  assert.deepEqual(status({ ...sized, reservation: compute() }, hold(2)).resize, {
    size: { cpuMillis: 4000, memoryMiB: 8192 }, phase: 'waiting', runningSessions: 2, queuedSessions: 0, backgroundJobs: 0,
    message: 'Restarting at 4 cores / 8 GiB after 2 running sessions finish.',
  });
  assert.equal(status({ ...sized, reservation: compute() }, hold(1)).resize?.message, 'Restarting at 4 cores / 8 GiB after 1 running session finishes.');
  // What holds the drain is named, background jobs and queued sessions too.
  assert.equal(status({ ...sized, reservation: compute() }, hold(0, 2)).resize?.message, 'Restarting at 4 cores / 8 GiB after 2 background jobs finish.');
  assert.equal(status({ ...sized, reservation: compute() }, hold(0, 1)).resize?.message, 'Restarting at 4 cores / 8 GiB after 1 background job finishes.');
  assert.equal(status({ ...sized, reservation: compute() }, hold(1, 1)).resize?.message, 'Restarting at 4 cores / 8 GiB after 1 running session and 1 background job finish.');
  assert.equal(status({ ...sized, reservation: compute() }, hold(0, 0, 1)).resize?.message, 'Restarting at 4 cores / 8 GiB after 1 queued session finishes.');
  assert.equal(
    status({ ...sized, reservation: compute() }, hold(2, 3, 1)).resize?.message,
    'Restarting at 4 cores / 8 GiB after 2 running sessions, 1 queued session and 3 background jobs finish.',
  );
  // Nothing counted: idle, it is starting now; held by what is not counted (or no fresh report), once its work is done.
  assert.equal(status({ ...sized, reservation: compute() }, hold(0, 0, 0, true)).resize?.message, 'Restarting at 4 cores / 8 GiB now.');
  assert.equal(status({ ...sized, reservation: compute() }).resize?.message, 'Restarting at 4 cores / 8 GiB once its work is done.');
  assert.deepEqual(status({ ...sized, reservation: compute(), managementState: 'DRAINING', desiredState: 'SLEEPING', imageRollTo: 'img' }).resize, {
    size: { cpuMillis: 4000, memoryMiB: 8192 }, phase: 'restarting', runningSessions: 0, queuedSessions: 0, backgroundJobs: 0, message: 'Restarting at 4 cores / 8 GiB.',
  });
  // A drain to sleep is not a resize's restart.
  assert.equal(status({ ...sized, reservation: compute(), managementState: 'DRAINING', desiredState: 'SLEEPING' }).resize, undefined);
  // Cleared back to the profile's: it restarts at the profile's size.
  assert.equal(status({ reservation: compute({ cpuMillis: 4000, memoryMiB: 8192 }) }).resize?.message, 'Restarting at 2 cores / 4 GiB once its work is done.');
  // At its size, by its own record or by being the profile's: nothing.
  assert.equal(status({ ...sized, reservation: compute({ cpuMillis: 4000, memoryMiB: 8192 }) }).resize, undefined);
  assert.equal(status({ reservation: compute() }).resize, undefined);
  assert.equal(status({ sizeCpuMillis: 2000, sizeMemoryMiB: 4096, sizeSetBy: 'a', sizeSetAt: NOW, reservation: compute() }).resize, undefined, 'a size equal to the profile\'s is the profile\'s');
  // Asleep (no compute held), on its way up, or for a disabled owner: nothing.
  assert.equal(status({ ...sized, reservation: { version: 1, pool: 'p', storage: null, compute: null }, managementState: 'SLEEPING', desiredState: 'SLEEPING' }).resize, undefined);
  assert.equal(status({ ...sized, reservation: compute(), managementState: 'STARTING' }).resize, undefined);
  assert.equal(managedRunnerStatus({
    enabled: true, available: true, ownerDisabled: true, mapping: mapping({ ...sized, reservation: compute() }), runner: beat(1_000), now: NOW, heartbeatFreshMs: FRESH, standardSize: standard,
  }).resize, undefined);
  // A server that cannot say its standard size says nothing.
  assert.equal(managedRunnerStatus({ enabled: true, available: true, mapping: mapping({ ...sized, reservation: compute() }), runner: beat(1_000), now: NOW, heartbeatFreshMs: FRESH }).resize, undefined);
});
