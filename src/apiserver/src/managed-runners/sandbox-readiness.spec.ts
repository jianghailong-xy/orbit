import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';

import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { Pod } from './kube-client';
import { SANDBOX_NETWORK_UNPROVEN, SandboxReadiness } from './sandbox-readiness';

test('until the first canary after a start has ended, creates and wakes are refused in plain words', async () => {
  const sandbox = testManagedRunnerProfile({ sandbox: true }).sandbox!;
  const kube = new FakeKubeCluster(sandbox.context.namespace).sandboxClient();
  kube.runtimeClassExists = kube.storageClassExists = async () => true;
  let phase = 'Running';
  let canary: Pod;
  kube.pods.create = async (pod) => (canary = pod);
  kube.pods.get = async () => ({ ...canary, status: { phase } });
  kube.pods.delete = async () => {};
  const db = { managedSandbox: { findFirst: async () => null } } as unknown as PrismaClient;
  const log = { log: () => undefined, warn: () => undefined, error: () => undefined };
  const gate = new SandboxReadiness(db, kube, sandbox, 'deployment', { log, sleep: () => new Promise((resolve) => setTimeout(resolve, 1)) });
  const CHECKING = {
    code: SANDBOX_NETWORK_UNPROVEN,
    message: 'Orbit has just restarted and is checking that sandboxes are safely cut off from private networks. No sandbox can start until that check passes, usually within a minute. Try again shortly.',
  };

  // The refusal stands before the check begins and while it runs: only its words are plain.
  await gate.checkClasses();
  assert.deepEqual(await gate.refusal(), CHECKING);
  const running = gate.startCanary();
  assert.deepEqual(await gate.refusal(), CHECKING);
  phase = 'Failed';
  await running;
  const failed = await gate.refusal();
  assert.equal(failed?.code, SANDBOX_NETWORK_UNPROVEN);
  assert.match(failed!.message, /not proven confined/, 'a check that failed is not one still running');
  phase = 'Succeeded';
  await gate.startCanary();
  assert.equal(await gate.refusal(), null);
});
