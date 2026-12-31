import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ForbiddenException } from '@nestjs/common';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { ManagedRunnerService } from './managed-runner.service';

// An administrator's VM runner for an account with none yet (ManagedRunnerService.createVmMapping): the mapping a
// sign-in makes, with vmShape set from the start, held to the same rules. Without a database: the writes are recorded.

const ON = { enabled: true, problem: null } as const;
const OWNER = '0199a1b2-0000-7000-8000-000000000001';

function world(options: { disabled?: boolean; eligible?: boolean } = {}) {
  const created: Array<Record<string, unknown>> = [];
  const kicks = { n: 0 };
  const backend = {
    name: 'kubernetes',
    location: { clusterKey: 'lab', namespace: 'orbit-cloud' },
    names: (id: string) => ({ volume: `mr-data-${id}` }),
  };
  const runtime = {
    available: true, profile: testManagedRunnerProfile(), manager: { backend } as never, worker: { kick: () => void (kicks.n += 1) } as never,
  } as ManagedRunnerRuntime;
  const prisma = {
    account: { findUnique: async () => ({ closedAt: null, user: { disabledAt: options.disabled ? new Date() : null } }) },
    runner: { create: async () => ({ id: 'runner-1' }) },
    managedRunner: {
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: 'mapping-1', ...data };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
  };
  const service = new ManagedRunnerService(prisma as never, ON, runtime, { eligible: async () => options.eligible ?? true });
  return { service, created, kicks };
}

test('the mapping is made VM-shaped before the manager first admits it, and the manager is woken', async () => {
  const w = world();
  const mapping = await w.service.createVmMapping(OWNER);
  assert.equal(mapping.vmShape, true);
  assert.equal(w.created.length, 1);
  assert.equal(w.created[0].vmShape, true, 'stored with the mapping, so no runc instance is ever started first');
  assert.equal(w.created[0].ownerId, OWNER);
  assert.match(String(w.created[0].lastRequestKey), /^admin-vm-shape:/);
  assert.equal(w.kicks.n, 1);
});

test('a disabled or ineligible account gets no mapping', async () => {
  for (const options of [{ disabled: true }, { eligible: false }]) {
    const w = world(options);
    await assert.rejects(w.service.createVmMapping(OWNER), ForbiddenException);
    assert.deepEqual(w.created, []);
    assert.equal(w.kicks.n, 0);
  }
});

test('a sign-in still makes a runc mapping', async () => {
  const w = world();
  await w.service.signedIn({ id: OWNER });
  assert.equal(w.created.length, 1);
  assert.equal('vmShape' in w.created[0], false);
});
