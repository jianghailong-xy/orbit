import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PrismaClient } from '@prisma/client';

import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { SandboxReadiness } from './sandbox-readiness';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { HttpException } from '@nestjs/common';
import { KubeApiError, type Pod } from './kube-client';

test('device, per-image proof and breach gates are independent of Linux runtime readiness', async () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const sandbox = profile.sandbox!;
  const android = testAndroidProfile();
  const image = android.profiles['api36-phone'];
  const kube = new FakeKubeCluster(sandbox.context.namespace).sandboxClient();
  let capacity = '0';
  let ready = 'True';
  let hostnameLabel = 'worker';
  kube.getNode = async name => ({ metadata: { name, labels: { 'kubernetes.io/hostname': hostnameLabel } },
    status: { conditions: [{ type: 'Ready', status: ready }], allocatable: { [android.kvmResourceName]: capacity } } });
  const pods: Pod[] = [];
  kube.pods.create = async pod => { pods.push(pod); return pod; };
  kube.pods.get = async name => {
    const pod = pods.find(p => p.metadata.name === name)!;
    return { ...pod, status: { phase: pod.metadata.labels?.['orbit.dev/android-profile'] === 'api36-tablet' ? 'Failed' : 'Succeeded' } };
  };
  kube.pods.delete = async () => {};
  const kinds: string[] = [];
  let remoteBreach = false;
  const db = { managedSandbox: { findFirst: async ({ where }: { where: { kind: string } }) => {
    kinds.push(where.kind);
    return remoteBreach && where.kind === 'ANDROID' ? { id: 'remote', networkBreachAt: new Date() } : null;
  } } } as unknown as PrismaClient;
  const readiness = () => new SandboxReadiness(db, kube, sandbox, 'deployment');
  async function checkCreate(expectedStatus: number, expectedCode: string, gate: SandboxReadiness, name?: string) {
    const lifecycle = new SandboxLifecycle(db, kube, profile, { resolve: async () => assert.fail('Unexpected Linux image resolution') }, { readiness: gate });
    await assert.rejects(lifecycle.create({ accountId: 'owner', kind: 'ANDROID', profile: name,
      runsForSessionId: null, createdByRunnerId: null, createdBySessionId: null }), (error: unknown) => {
      assert.ok(error instanceof HttpException);
      assert.equal(error.getStatus(), expectedStatus);
      assert.equal((error.getResponse() as { code: string }).code, expectedCode);
      return true;
    });
  }
  await checkCreate(403, 'ANDROID_SANDBOX_DISABLED', readiness());
  sandbox.android = { enabled: false, error: 'invalid selector' };
  await checkCreate(503, 'ANDROID_PROFILE_INVALID', readiness());
  sandbox.android = android;
  const gate = readiness();
  await checkCreate(400, 'ANDROID_PROFILE_UNKNOWN', gate, 'unknown');
  await gate.refreshAndroid();
  await checkCreate(503, 'ANDROID_KVM_UNAVAILABLE', gate);
  assert.equal(pods.length, 0);
  capacity = '1';
  ready = 'False';
  await gate.refreshAndroid();
  await checkCreate(503, 'ANDROID_KVM_UNAVAILABLE', gate);
  ready = 'True';
  hostnameLabel = 'another-node';
  await gate.refreshAndroid();
  await checkCreate(503, 'ANDROID_KVM_UNAVAILABLE', gate);
  hostnameLabel = 'worker';
  await gate.refreshAndroid();
  assert.equal(pods.length, 2);
  for (const pod of pods) {
    assert.ok(pod.metadata.name.startsWith('sandbox-android-canary-'));
    assert.deepEqual(pod.spec.nodeSelector, android.nodeSelector);
    assert.equal(pod.spec.runtimeClassName, undefined);
    assert.equal(pod.spec.activeDeadlineSeconds, 180);
    const [container] = pod.spec.containers as { command: string[]; resources: { requests: Record<string, string> }; image: string }[];
    assert.deepEqual(container.command, ['/.orbit/orbit-emu-init', 'canary']);
    assert.equal(container.image, image.image);
    assert.equal(container.resources.requests[android.kvmResourceName], '1');
  }
  assert.equal(await gate.androidRefusal(), null);
  assert.deepEqual(kinds, ['ANDROID']);
  await checkCreate(503, 'ANDROID_READINESS_UNPROVEN', gate, 'api36-tablet');
  assert.equal((await gate.refusal())?.code, 'SANDBOX_RUNTIME_MISSING');
  kube.runtimeClassExists = kube.storageClassExists = async () => true;
  await gate.checkClasses();
  await gate.startCanary();
  remoteBreach = true;
  await checkCreate(503, 'ANDROID_READINESS_UNPROVEN', gate);
  assert.equal(await gate.refusal(), null);
  remoteBreach = false;
  gate.androidBreached('test', ['private listener']);
  assert.equal((await gate.androidRefusal())?.code, 'ANDROID_READINESS_UNPROVEN');
  assert.equal(await gate.refusal(), null);
  assert.deepEqual(kinds, ['ANDROID', 'ANDROID', 'LINUX', 'LINUX']);
  kube.pods.create = async () => { throw new KubeApiError(403, 'Forbidden', 'exceeded quota'); };
  await gate.refreshAndroid();
  assert.equal(gate.androidWaitingForRoom('api36-tablet'), true);
  await checkCreate(503, 'ANDROID_READINESS_UNPROVEN', gate, 'api36-tablet');
  assert.equal(gate.waitingForRoom(), false);
  const fresh = readiness();
  await fresh.refreshAndroid();
  assert.equal(fresh.androidWaitingForRoom('api36-phone'), true);
  assert.equal(await fresh.androidRefusal(), null, 'first capacity wait permits queueing');
});

test('finishing a canary Pod brings an idle sandbox queue retryAt forward to 3 s', async () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const sandbox = profile.sandbox!;
  const android = testAndroidProfile();
  sandbox.android = android;
  const kube = new FakeKubeCluster(sandbox.context.namespace).sandboxClient();
  kube.getNode = async name => ({
    metadata: { name, labels: { 'kubernetes.io/hostname': 'worker' } },
    status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { [android.kvmResourceName]: '1' } },
  });
  let created: Pod | null = null;
  kube.pods.create = async pod => { created = pod; return pod; };
  kube.pods.get = async () => ({ ...created!, status: { phase: 'Succeeded' } });
  kube.pods.delete = async () => {};

  const now = new Date('2026-12-08T14:47:30.000Z');
  const updates: Array<{ where: unknown; data: { retryAt: Date } }> = [];
  const db = {
    managedSandbox: { findFirst: async () => null },
    managedSandboxQueue: {
      updateMany: async (args: { where: unknown; data: { retryAt: Date } }) => {
        updates.push(args);
        return { count: 1 };
      },
    },
  } as unknown as PrismaClient;

  const gate = new SandboxReadiness(db, kube, sandbox, 'dep-1', { now: () => now });
  await gate.refreshAndroid();
  assert.equal(updates.length, 2, 'each finished Android canary wakes an idle queue');
  assert.deepEqual(updates[0], {
    where: {
      deploymentId: 'dep-1',
      retryAt: { gt: new Date('2026-12-08T14:47:33.000Z') },
      OR: [{ passLeaseUntil: null }, { passLeaseUntil: { lte: now } }],
    },
    data: { retryAt: new Date('2026-12-08T14:47:33.000Z') },
  });

  // A canary refused by quota never held a Pod, so it does not wake the queue.
  updates.length = 0;
  kube.pods.create = async () => { throw new KubeApiError(403, 'Forbidden', 'exceeded quota'); };
  const blocked = new SandboxReadiness(db, kube, sandbox, 'dep-1', { now: () => now });
  await blocked.refreshAndroid();
  assert.equal(updates.length, 0);
});
