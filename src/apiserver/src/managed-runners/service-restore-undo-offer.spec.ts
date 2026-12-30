import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedService } from '@prisma/client';

import type { ServiceLifecycle } from './service-lifecycle';
import { restoreUndoOffer, SERVICE_VOLUME_MISSING_DETAIL } from './service-restore-undo-offer';

const row = (over: Partial<ManagedService> = {}): ManagedService => ({
  id: 'svc', healthDetail: null, pvcName: 'pvc', ...over,
} as ManagedService);

test('restoreUndoOffer uses the stored missing-volume detail without a cluster read', async () => {
  const lifecycle = { claim: async () => { throw new Error('claim should not run'); } } as unknown as ServiceLifecycle;
  assert.equal(await restoreUndoOffer(lifecycle, row({ healthDetail: SERVICE_VOLUME_MISSING_DETAIL })), 'withholds');
});

test('restoreUndoOffer offers or withholds from claim, and stays unknown on other errors', async () => {
  const offers = { claim: async () => ({}) } as unknown as ServiceLifecycle;
  assert.equal(await restoreUndoOffer(offers, row()), 'offers');
  const withholds = { claim: async () => null } as unknown as ServiceLifecycle;
  assert.equal(await restoreUndoOffer(withholds, row()), 'withholds');
  const unknown = { claim: async () => { throw new Error('apiserver unavailable'); } } as unknown as ServiceLifecycle;
  assert.equal(await restoreUndoOffer(unknown, row()), 'unknown');
});
