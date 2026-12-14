import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedRunner } from '@prisma/client';

import { testDockerRunnerProfile } from '../test-support/docker-runner-profile.fixture';
import { FakeDockerChannel } from '../test-support/fake-docker-channel';
import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { DockerBackend } from './docker-backend';
import type { Pod } from './kube-client';
import { KubernetesBackend } from './kubernetes-backend';
import { computeShare } from './managed-runner-capacity';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { managedAdmissionProbeName, managedPodName, managedPvcName } from './managed-runner-resources';
import { sizedProfile } from './managed-runner-size';

// A Cloud Runner is built with its account's own size (managed_runner.size_cpu_millis / size_memory_mib), on
// Kubernetes and on Docker; one with no size, or one at the profile's own, is built exactly as the profile says.
// The manager reserving a sized runner's compute is docker-backend.pg.spec.ts (15) and managed-runner-manager.pg.spec.ts (15).

const RUNNER = '0195c0de-0000-7000-8000-0000000000a1';
const OWNER = '0195c0de-0000-7000-8000-0000000000b1';
const GiB = 2 ** 30;
const MiB = 2 ** 20;
const SIZED = { sizeCpuMillis: 4000, sizeMemoryMiB: 8192 };
const UNSIZED = { sizeCpuMillis: null, sizeMemoryMiB: null };

function mapping(change: Partial<ManagedRunner> = {}): ManagedRunner {
  return {
    id: 'mapping', ownerId: OWNER, runnerId: RUNNER, generation: 1, namespace: 'orbit-cloud-test', pvcName: managedPvcName(RUNNER),
    pvcUid: null, pvUid: null, volumeHandle: null, podName: null, podUid: null, nodeName: null, volumeInitializedAt: null, attempt: 0,
    ...UNSIZED, ...change,
  } as ManagedRunner;
}

async function kubePodOf(size: Partial<ManagedRunner>, profile: ManagedRunnerProfile = testManagedRunnerProfile()) {
  const cluster = new FakeKubeCluster(profile.kubernetes.namespace);
  const backend = new KubernetesBackend(cluster.client(), profile);
  const volume = await backend.createVolume(mapping());
  const backing = (await backend.readBacking(volume))!;
  const recorded = mapping({ pvcUid: volume.uid, pvUid: backing.uid, volumeHandle: backing.handle, ...size });
  await backend.createInstance(recorded);
  const pod = cluster.object<Pod>('pods', managedPodName(RUNNER))!;
  const container = (list: 'containers' | 'initContainers', name: string) =>
    (pod.spec[list] as Array<{ name: string; resources: unknown }>).find((c) => c.name === name)!.resources;
  return { backend, recorded, runner: container('containers', 'runner'), init: container('initContainers', 'private-volume-directories') };
}

test('Kubernetes: a sized account\'s runner Pod carries its CPU and memory as limits, its requests at the profile\'s ratio', async () => {
  const profile = testManagedRunnerProfile();
  // The fixture's runner: requests 1000m / 2Gi, limits 2000m / 4Gi, so requests are half the limits.
  assert.deepEqual(profile.runner.resources.runner, { requests: { cpu: '1000m', memory: '2Gi' }, limits: { cpu: '2000m', memory: '4Gi' } });
  const { backend, recorded, runner, init } = await kubePodOf(SIZED, profile);
  assert.deepEqual(runner, { requests: { cpu: '2000m', memory: '4096Mi' }, limits: { cpu: '4000m', memory: '8192Mi' } });
  assert.deepEqual(init, profile.runner.resources.init, 'the init container keeps the profile\'s');
  assert.deepEqual(
    backend.computeShare(recorded),
    { cpuMillis: 2000, memoryBytes: 4 * GiB, ephemeralBytes: 2 * GiB, pods: 1, attachments: 1, activeUsers: 1 },
    'its compute share is its own requests',
  );
});

test('Kubernetes: an unsized account\'s runner Pod, and one sized at the profile\'s own size, carry the profile\'s resources unchanged', async () => {
  const profile = testManagedRunnerProfile();
  for (const size of [UNSIZED, { sizeCpuMillis: 2000, sizeMemoryMiB: 4096 }]) {
    const { backend, recorded, runner, init } = await kubePodOf(size, profile);
    assert.deepEqual(runner, profile.runner.resources.runner, JSON.stringify(size));
    assert.deepEqual(init, profile.runner.resources.init);
    assert.deepEqual(backend.computeShare(recorded), computeShare(profile));
  }
  assert.deepEqual(new KubernetesBackend(new FakeKubeCluster().client(), profile).computeShare(), computeShare(profile), 'no mapping: the profile\'s share');
});

test('Kubernetes: the admission probe is the sized Pod too', async () => {
  const profile = testManagedRunnerProfile();
  const cluster = new FakeKubeCluster(profile.kubernetes.namespace);
  const backend = new KubernetesBackend(cluster.client(), profile);
  const volume = await backend.createVolume(mapping());
  const probes: Pod[] = [];
  const client = cluster.client();
  const pods = client.pods;
  const recording = { ...client, pods: { ...pods, create: async (pod: Pod, options?: { dryRun?: boolean }) => (probes.push(pod), pods.create(pod, options)) } };
  const watched = new KubernetesBackend(recording as typeof client, profile);
  await watched.requireInstanceGuard(mapping({ pvcUid: volume.uid, ...SIZED })).catch(() => undefined);
  const probe = probes.find((p) => p.metadata.name === managedAdmissionProbeName(RUNNER))!;
  const runner = (probe.spec.containers as Array<{ name: string; resources: unknown }>).find((c) => c.name === 'runner')!;
  assert.deepEqual(runner.resources, { requests: { cpu: '2000m', memory: '4096Mi' }, limits: { cpu: '4000m', memory: '8192Mi' } });
});

test('Kubernetes: a request that is not a whole millicore or MiB at the ratio is rounded up, never above the limit', () => {
  const profile = testManagedRunnerProfile();
  profile.runner.resources.runner = { requests: { cpu: '333m', memory: '1000Mi' }, limits: { cpu: '1', memory: '3000Mi' } };
  const sized = sizedProfile(profile, { sizeCpuMillis: 1001, sizeMemoryMiB: 1025 });
  // 1001 × 333 / 1000 = 333.3 → 334m; 1025 × 1000 / 3000 = 341.7 → 342Mi.
  assert.deepEqual(sized.runner.resources.runner, { requests: { cpu: '334m', memory: '342Mi' }, limits: { cpu: '1001m', memory: '1025Mi' } });
  const whole = sizedProfile(profile, { sizeCpuMillis: 8000, sizeMemoryMiB: 64 * 1024 });
  assert.deepEqual(whole.runner.resources.runner, { requests: { cpu: '2664m', memory: '21846Mi' }, limits: { cpu: '8000m', memory: '65536Mi' } });
  // Requests equal to the limits stay equal.
  profile.runner.resources.runner = { requests: { cpu: '2', memory: '4Gi' }, limits: { cpu: '2', memory: '4Gi' } };
  assert.deepEqual(sizedProfile(profile, { sizeCpuMillis: 3500, sizeMemoryMiB: 6000 }).runner.resources.runner, {
    requests: { cpu: '3500m', memory: '6000Mi' }, limits: { cpu: '3500m', memory: '6000Mi' },
  });
  assert.equal(sizedProfile(profile, UNSIZED), profile, 'no size: the profile itself');
  assert.equal(sizedProfile(profile, null), profile);
});

async function dockerRequestOf(size: Partial<ManagedRunner>) {
  const profile = testDockerRunnerProfile();
  const channel = new FakeDockerChannel(profile.docker.instanceId, profile.runner.image);
  const backend = new DockerBackend(channel, profile);
  const base = mapping({ backend: 'docker', clusterKey: 'docker-fake', namespace: 'orbit-docker-fake' } as Partial<ManagedRunner>);
  const volume = await backend.createVolume(base);
  const backing = await backend.readBacking(volume);
  const recorded = mapping({ ...base, pvcUid: volume.uid, pvUid: backing.uid, volumeHandle: backing.handle, ...size });
  await backend.issueCredential(recorded, 'the-credential-0123456789');
  await backend.createInstance(recorded);
  return { profile, backend, recorded, request: channel.containers.get(managedPodName(RUNNER))!.request };
}

test('Docker: a sized account\'s channel request carries its CPU and memory; the PID and tmp limits stay the profile\'s', async () => {
  const { backend, recorded, request } = await dockerRequestOf(SIZED);
  assert.deepEqual(request.resources, { cpuMillis: 4000, memoryBytes: 8 * GiB, pids: 1024, tmpBytes: 512 * MiB });
  assert.deepEqual(
    backend.computeShare(recorded),
    { cpuMillis: 4000, memoryBytes: 8 * GiB, ephemeralBytes: 512 * MiB, pods: 1, attachments: 1, activeUsers: 1 },
    'its compute share is its own limits',
  );
});

test('Docker: an unsized account\'s channel request carries the profile\'s CPU and memory', async () => {
  const { profile, backend, recorded, request } = await dockerRequestOf(UNSIZED);
  assert.deepEqual(profile.runner.resources, { cpu: '1', memory: '2Gi', pids: 1024 });
  assert.deepEqual(request.resources, { cpuMillis: 1000, memoryBytes: 2 * GiB, pids: 1024, tmpBytes: 512 * MiB });
  assert.deepEqual(backend.computeShare(recorded), backend.computeShare());
});
