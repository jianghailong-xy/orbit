/**
 * A sandbox's size (docs/sandbox-design.md §4.2, §4.3, §5; sandbox-sizes.ts): CPU is the one size chosen, memory follows
 * it at the profile's `memoryGiBPerCore` and disk at its `diskGiBPerCore`; a sandbox Pod's memory request equals its
 * limit and its CPU limit is the profile's factor times the request; and neither the profile's figures nor the code
 * hold a CPU, memory or disk ceiling.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { buildSandboxRunPod, buildSandboxUnpackPod } from './managed-sandbox-pods';
import { coresText, diskGiBOfCpu, isSandboxCpu, memoryMiBOfCpu, parseSandboxSizes, sandboxSizes } from './sandbox-sizes';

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

test('Pod requests and limits follow the profile: CPU and memory requests scale by request factors, limits equal reserved memory and limitFactor x reserved CPU', () => {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const withFactors = (sizes?: { cpuRequestFactor?: number; cpuLimitFactor?: number; memoryRequestFactor?: number }) => {
    const { sizes: _s, ...rest } = profile.sandbox!;
    return { ...rest, ...(sizes === undefined ? {} : { sizes }) };
  };
  for (const [sandbox, requestCpu, limitCpu, requestMemory] of [
    [withFactors(), '750m', '3', '1536Mi'],
    [withFactors({ cpuRequestFactor: 1, memoryRequestFactor: 1 }), '1500m', '3', '3Gi'],
    [withFactors({ cpuRequestFactor: 0.25, cpuLimitFactor: 3, memoryRequestFactor: 0.25 }), '375m', '4500m', '768Mi'],
    [withFactors({ cpuLimitFactor: 1 }), '750m', '1500m', '1536Mi'],
  ] as const) {
    for (const pod of [buildSandboxRunPod(row, sandbox), buildSandboxUnpackPod(row, sandbox)]) {
      const { requests, limits } = resourcesOf(pod);
      assert.deepEqual(requests, { cpu: requestCpu, memory: requestMemory, 'ephemeral-storage': '512Mi' });
      assert.equal(limits.memory, '3Gi');
      assert.equal(limits['ephemeral-storage'], requests['ephemeral-storage']);
      assert.equal(limits.cpu, limitCpu);
    }
  }
});

test('absent sizes are today\'s figures: 1 core, 4 GiB of memory and 8 GiB of disk per core, and no ceiling among them', () => {
  assert.deepEqual(sandboxSizes(undefined), {
    defaults: { cpuMillis: 1000, memoryMiB: 4096, diskGiB: 8 },
    memoryGiBPerCore: 4,
    diskGiBPerCore: 8,
    ephemeralMiB: 1024,
    cpuRequestFactor: 0.5,
    cpuLimitFactor: 2,
    memoryRequestFactor: 0.5,
  });
});

test('memory follows CPU at the profile\'s memoryGiBPerCore', () => {
  assert.equal(memoryMiBOfCpu(4000, 4), 16 * 1024, '4 cores is 16 GiB');
  assert.equal(memoryMiBOfCpu(500, 4), 2 * 1024);
  assert.equal(memoryMiBOfCpu(1500, 4), 6 * 1024);
  assert.equal(memoryMiBOfCpu(16_000, 4), 64 * 1024);
  // The ratio is the profile's: another one changes the memory a CPU gives, the default sandbox's included.
  assert.equal(memoryMiBOfCpu(4000, 2), 8 * 1024);
  assert.equal(memoryMiBOfCpu(1500, 3), 4608);
  assert.deepEqual(sandboxSizes({ sizes: { memoryGiBPerCore: 2 } }).defaults, { cpuMillis: 1000, memoryMiB: 2048, diskGiB: 8 });
  assert.deepEqual(sandboxSizes({ sizes: { memoryGiBPerCore: 8, cpuMillis: { default: 500 } } }).defaults, { cpuMillis: 500, memoryMiB: 4096, diskGiB: 4 });
});

test('disk follows CPU at the profile\'s diskGiBPerCore, in whole GiB rounded up', () => {
  assert.equal(diskGiBOfCpu(1000, 10), 10, '1 core is 10 GiB');
  assert.equal(diskGiBOfCpu(500, 10), 5);
  assert.equal(diskGiBOfCpu(1500, 10), 15);
  assert.equal(diskGiBOfCpu(4000, 10), 40);
  assert.equal(diskGiBOfCpu(16_000, 10), 160);
  // A half core at an odd ratio leaves half a GiB, which a volume of whole GiB rounds up.
  assert.equal(diskGiBOfCpu(500, 5), 3);
  assert.equal(diskGiBOfCpu(1500, 3), 5);
  assert.deepEqual(sandboxSizes({ sizes: { diskGiBPerCore: 20 } }).defaults, { cpuMillis: 1000, memoryMiB: 4096, diskGiB: 20 });
  assert.deepEqual(sandboxSizes({ sizes: { diskGiBPerCore: 10, cpuMillis: { default: 2000 } } }).defaults, { cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 });
});

test('a CPU is a positive whole number of half cores, however large', () => {
  for (const ok of [500, 1000, 1500, 2000, 16_000, 64_000, 1_000_000]) assert.equal(isSandboxCpu(ok), true, String(ok));
  for (const bad of [0, -500, 250, 750, 1000.5, 1001, NaN, Infinity, '1000', null, undefined]) assert.equal(isSandboxCpu(bad), false, String(bad));
  assert.deepEqual([coresText(1000), coresText(500), coresText(16_000), coresText(2500)], ['1 core', '0.5 cores', '16 cores', '2.5 cores']);
});

test('the profile holds no CPU, memory or disk ceiling: one that names any is told what took its place', () => {
  const problemsOf = (sizes: unknown) => {
    const problems: string[] = [];
    parseSandboxSizes(sizes, problems);
    return problems;
  };
  assert.deepEqual(problemsOf({ cpuMillis: { default: 2000 }, memoryGiBPerCore: 4, diskGiBPerCore: 10, ephemeralMiB: 1024, cpuRequestFactor: 0.5, cpuLimitFactor: 2, memoryRequestFactor: 0.5 }), []);
  assert.deepEqual(problemsOf({ cpuRequestFactor: 0 }), ['sandbox.sizes.cpuRequestFactor must be a number greater than 0 and at most 1']);
  assert.deepEqual(problemsOf({ cpuRequestFactor: 1.5 }), ['sandbox.sizes.cpuRequestFactor must be a number greater than 0 and at most 1']);
  assert.deepEqual(problemsOf({ memoryRequestFactor: 0 }), ['sandbox.sizes.memoryRequestFactor must be a number greater than 0 and at most 1']);
  assert.deepEqual(problemsOf({ memoryRequestFactor: 1.5 }), ['sandbox.sizes.memoryRequestFactor must be a number greater than 0 and at most 1']);
  // No default CPU is too large for the profile: nothing in it or in the code is a ceiling to hold it to.
  assert.deepEqual(problemsOf({ cpuMillis: { default: 512_000 }, memoryGiBPerCore: 64, diskGiBPerCore: 100 }), []);
  assert.deepEqual(problemsOf({ cpuMillis: { default: 1000, ceiling: 2000 } }), [
    'sandbox.sizes.cpuMillis.ceiling is not read: the largest sandbox is set in Admin → Sandboxes; remove it',
  ]);
  assert.deepEqual(problemsOf({ memoryMiB: { default: 4096, ceiling: 8192 } }), [
    "sandbox.sizes.memoryMiB is not read: a sandbox's memory follows its CPU at sandbox.sizes.memoryGiBPerCore, and the largest sandbox is set in Admin → Sandboxes; remove it",
  ]);
  assert.deepEqual(problemsOf({ diskGiB: { default: 10, ceiling: 20 } }), [
    "sandbox.sizes.diskGiB is not read: a sandbox's disk follows its CPU at sandbox.sizes.diskGiBPerCore, and the largest sandbox is set in Admin → Sandboxes; remove it",
  ]);
});

test('the example profile and the code name no CPU, memory or disk ceiling', () => {
  const repo = path.resolve(__dirname, '..', '..', '..', '..');
  const example = JSON.parse(readFileSync(path.join(repo, 'deploy/managed-runner/manager-profile-sandbox.example.json'), 'utf8')) as { sizes: Record<string, unknown> };
  assert.deepEqual(example.sizes, { cpuMillis: { default: 1000 }, memoryGiBPerCore: 4, diskGiBPerCore: 8, ephemeralMiB: 1024, cpuRequestFactor: 0.5, cpuLimitFactor: 2, memoryRequestFactor: 0.5 });
  const problems: string[] = [];
  parseSandboxSizes(example.sizes, problems);
  assert.deepEqual(problems, []);
  // Neither the sizes module nor admission holds a ceiling of any size.
  const source = (file: string) => readFileSync(path.join(repo, 'src/apiserver/src/managed-runners', file), 'utf8');
  assert.equal(/SANDBOX_SIZE_CEILINGS|ceilings\b|diskCeiling|SANDBOX_DISK_GIB\b/.test(source('sandbox-sizes.ts') + source('managed-sandbox-capacity.ts')), false);
  const refusals = [...source('managed-sandbox-capacity.ts').matchAll(/^export const (SANDBOX_[A-Z_]+) = '\1';/gm)].map((m) => m[1]).sort();
  assert.deepEqual(refusals, [
    'SANDBOX_CPU_INVALID', 'SANDBOX_DISK_FOLLOWS_CPU', 'SANDBOX_KEPT_LIMIT', 'SANDBOX_MEMORY_FOLLOWS_CPU', 'SANDBOX_NOT_WAKEABLE', 'SANDBOX_NO_CAPACITY',
    'SANDBOX_OVER_LARGEST', 'SANDBOX_SESSION_ENDED',
  ], 'no size refusal is a ceiling: memory and disk follow CPU, and the largest CPU is the administrators\'');
});
