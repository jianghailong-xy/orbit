import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedService } from '@prisma/client';

import { restoreEligible, serviceSettled } from './service-restore-eligibility';

const row = (over: Partial<ManagedService> = {}): ManagedService => ({
  id: 'svc', accountId: 'acct', name: 'app', state: 'RUNNING', stopReason: null, restoreId: null,
  snapshotPvcName: null, currentReleaseId: 'rel-1', targetReleaseId: 'rel-1', pvcName: 'pvc',
  ...over,
} as ManagedService);

test('serviceSettled is true only without a snapshot clone or a new target release', () => {
  assert.equal(serviceSettled(row({})), true);
  assert.equal(serviceSettled(row({ targetReleaseId: 'rel-2' })), false);
  assert.equal(serviceSettled(row({ snapshotPvcName: 'snap' })), false);
});

test('restoreEligible matches what restore accepts for recovering vs ordinary deploy', () => {
  assert.equal(restoreEligible(row({ state: 'RUNNING' }), false), true);
  assert.equal(restoreEligible(row({ state: 'STOPPED' }), false), true);
  assert.equal(restoreEligible(row({ state: 'DEPLOYING', targetReleaseId: 'rel-2' }), false), false, 'ordinary deploy');
  assert.equal(restoreEligible(row({ state: 'DEPLOYING', targetReleaseId: 'rel-1' }), true), true, 'recovery');
  assert.equal(restoreEligible(row({ state: 'DEPLOYING', targetReleaseId: 'rel-1', restoreId: 'r1' }), false), false, 'restore running');
  assert.equal(restoreEligible(row({ state: 'STOPPING' }), false), false);
  assert.equal(restoreEligible(row({ state: 'PROVISIONING' }), false), false);
});
