/**
 * A sandbox Pod's resources follow the profile's sizes (docs/sandbox-design.md §4.3; sandbox-sizes.ts): memory request
 * equals limit, the CPU limit is the profile's factor times the request, and with the profile naming none the factor is
 * today's 2.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { buildSandboxRunPod, buildSandboxUnpackPod } from './managed-sandbox-pods';
import { sandboxSizes } from './sandbox-sizes';

const row = {
  id: '0190a3b2-0000-7000-8000-000000000001',
  deploymentId: 'env',
  imageRef: 'postgres:17',
  imageDigest: `sha256:${'c'.repeat(64)}`,
  reservedCpu: 1500,
  reservedMemoryMiB: 3072,
  reservedEphemeralMiB: 512,
};
const resourcesOf = (pod: { spec: Record<string, unknown> }) =>
  (pod.spec.containers as Array<{ resources: { requests: Record<string, string>; limits: Record<string, string> } }>)[0].resources;

test('Pod requests and limits follow the profile: memory request = limit, CPU limit = factor x request', () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const withFactor = (cpuLimitFactor?: number) => {
    const { sizes: _s, ...rest } = profile.sandbox!;
    return { ...rest, ...(cpuLimitFactor === undefined ? {} : { sizes: { cpuLimitFactor } }) };
  };
  for (const [sandbox, limitCpu] of [[withFactor(), '3'], [withFactor(3), '4500m'], [withFactor(1), '1500m']] as const) {
    for (const pod of [buildSandboxRunPod(row, sandbox), buildSandboxUnpackPod(row, sandbox)]) {
      const { requests, limits } = resourcesOf(pod);
      assert.deepEqual(requests, { cpu: '1500m', memory: '3Gi', 'ephemeral-storage': '512Mi' });
      assert.equal(limits.memory, requests.memory);
      assert.equal(limits['ephemeral-storage'], requests['ephemeral-storage']);
      assert.equal(limits.cpu, limitCpu);
    }
  }
});

test('absent sizes are today\'s figures', () => {
  assert.deepEqual(sandboxSizes(undefined), {
    defaults: { cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10 },
    ceilings: { cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 },
    ephemeralMiB: 1024,
    cpuLimitFactor: 2,
  });
});
