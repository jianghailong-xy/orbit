/**
 * A sandbox's size (docs/sandbox-design.md §4.3, §5; sandbox-sizes.ts): CPU is the one size chosen and memory follows
 * it at the profile's `memoryGiBPerCore`; a sandbox Pod's memory request equals its limit and its CPU limit is the
 * profile's factor times the request; and neither the profile's figures nor the code hold a CPU or memory ceiling.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { buildSandboxRunPod, buildSandboxUnpackPod } from './managed-sandbox-pods';
import { coresText, isSandboxCpu, memoryMiBOfCpu, parseSandboxSizes, sandboxSizes } from './sandbox-sizes';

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

test('absent sizes are today\'s figures: 1 core, 4 GiB per core, and no CPU or memory ceiling among them', () => {
  assert.deepEqual(sandboxSizes(undefined), {
    defaults: { cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10 },
    memoryGiBPerCore: 4,
    diskCeilingGiB: 20,
    ephemeralMiB: 1024,
    cpuLimitFactor: 2,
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
  assert.deepEqual(sandboxSizes({ sizes: { memoryGiBPerCore: 2 } }).defaults, { cpuMillis: 1000, memoryMiB: 2048, diskGiB: 10 });
  assert.deepEqual(sandboxSizes({ sizes: { memoryGiBPerCore: 8, cpuMillis: { default: 500 } } }).defaults, { cpuMillis: 500, memoryMiB: 4096, diskGiB: 10 });
});

test('a CPU is a positive whole number of half cores, however large', () => {
  for (const ok of [500, 1000, 1500, 2000, 16_000, 64_000, 1_000_000]) assert.equal(isSandboxCpu(ok), true, String(ok));
  for (const bad of [0, -500, 250, 750, 1000.5, 1001, NaN, Infinity, '1000', null, undefined]) assert.equal(isSandboxCpu(bad), false, String(bad));
  assert.deepEqual([coresText(1000), coresText(500), coresText(16_000), coresText(2500)], ['1 core', '0.5 cores', '16 cores', '2.5 cores']);
});

test('the profile holds no CPU or memory ceiling: one that names either is told what took its place', () => {
  const problemsOf = (sizes: unknown) => {
    const problems: string[] = [];
    parseSandboxSizes(sizes, problems);
    return problems;
  };
  assert.deepEqual(problemsOf({ cpuMillis: { default: 2000 }, memoryGiBPerCore: 4, diskGiB: { default: 10, ceiling: 20 }, ephemeralMiB: 1024, cpuLimitFactor: 2 }), []);
  // No default CPU is too large for the profile: nothing in it or in the code is a ceiling to hold it to.
  assert.deepEqual(problemsOf({ cpuMillis: { default: 512_000 }, memoryGiBPerCore: 64 }), []);
  assert.deepEqual(problemsOf({ cpuMillis: { default: 1000, ceiling: 2000 } }), [
    'sandbox.sizes.cpuMillis.ceiling is not read: the largest sandbox is set in Admin → Sandboxes; remove it',
  ]);
  assert.deepEqual(problemsOf({ memoryMiB: { default: 4096, ceiling: 8192 } }), [
    "sandbox.sizes.memoryMiB is not read: a sandbox's memory follows its CPU at sandbox.sizes.memoryGiBPerCore, and the largest sandbox is set in Admin → Sandboxes; remove it",
  ]);
});

test('the example profile and the code name no CPU or memory ceiling', () => {
  const repo = path.resolve(__dirname, '..', '..', '..', '..');
  const example = JSON.parse(readFileSync(path.join(repo, 'deploy/managed-runner/manager-profile-sandbox.example.json'), 'utf8')) as { sizes: Record<string, unknown> };
  assert.deepEqual(example.sizes, { cpuMillis: { default: 1000 }, memoryGiBPerCore: 4, diskGiB: { default: 10, ceiling: 20 }, ephemeralMiB: 1024, cpuLimitFactor: 2 });
  const problems: string[] = [];
  parseSandboxSizes(example.sizes, problems);
  assert.deepEqual(problems, []);
  // The sizes module exports a ceiling for the disk alone, and admission refuses a size over one for the disk alone.
  const source = (file: string) => readFileSync(path.join(repo, 'src/apiserver/src/managed-runners', file), 'utf8');
  assert.equal(/SANDBOX_SIZE_CEILINGS|ceilings\b/.test(source('sandbox-sizes.ts') + source('managed-sandbox-capacity.ts')), false);
  const refusals = [...source('managed-sandbox-capacity.ts').matchAll(/^export const (SANDBOX_[A-Z_]+) = '\1';/gm)].map((m) => m[1]).sort();
  assert.deepEqual(refusals, [
    'SANDBOX_CPU_INVALID', 'SANDBOX_KEPT_LIMIT', 'SANDBOX_MEMORY_FOLLOWS_CPU', 'SANDBOX_NOT_WAKEABLE', 'SANDBOX_NO_CAPACITY', 'SANDBOX_OVER_LARGEST',
    'SANDBOX_RUNNING_LIMIT', 'SANDBOX_SIZE_OVER_CEILING',
  ], 'of the size refusals, one is the disk\'s ceiling and none is a CPU or memory ceiling');
  assert.match(source('managed-sandbox-capacity.ts'), /SANDBOX_SIZE_OVER_CEILING,\n\s+`A sandbox's disk is a whole number of GiB/);
});
