import assert from 'node:assert/strict';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { parseManagedRunnerProfile } from './managed-runner-profile';

const size = { cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 16384, guestCpus: 4, guestMemoryMiB: 6144 };
const client = { image: 'registry.example/orbit/win11@sha256:' + 'c'.repeat(64), ...size, tpm: true, secureBoot: true };
const windows = { enabled: true, kvmGid: 105, kvmResourceName: 'devices.kubevirt.io/kvm',
  nodeSelector: { 'kubernetes.io/hostname': 'workstation', 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' },
  profiles: { 'win11-dev': client } };
const android = { enabled: true, kvmGid: 108, kvmResourceName: 'devices.kubevirt.io/kvm', nodeSelector: { 'kubernetes.io/hostname': 'workstation' },
  profiles: Object.fromEntries(['api36-phone', 'api36-tablet'].map(name => [name, { image: 'registry.example/orbit/phone@sha256:' + 'a'.repeat(64),
    adbKeySecret: 'phone-v1', cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 2048 }])) };

function parse(section: unknown, extra: Record<string, unknown> = {}) {
  const parent = testManagedRunnerProfile({ sandbox: true });
  const parsed = parseManagedRunnerProfile({ ...parent, sandbox: { ...parent.sandbox, ...extra, ...(section === undefined ? {} : { windows: section }) } });
  assert.ok(parsed.ok && parsed.profile.backend !== 'docker', parsed.ok ? '' : parsed.problems.join('; '));
  return parsed.profile.sandbox!;
}

test('sandbox.windows: a valid block gives the one curated profile, win11-dev, at D3 sizes and the canary defaults', () => {
  const section = parse(windows).windows!;
  assert.ok(section.enabled);
  assert.deepEqual(section.canary, { intervalSeconds: 600, deadlineSeconds: 180, bootTimeoutSeconds: 60 });
  assert.deepEqual(Object.keys(section.profiles), ['win11-dev']);
  assert.deepEqual(section.profiles['win11-dev'], { ...client, cores: [2] }, 'an image from before 4 cores has 2 alone');
  const both = parse({ ...windows, profiles: { 'win11-dev': { ...client, cores: [2, 4] } } }).windows!;
  assert.deepEqual(both.enabled && both.profiles['win11-dev'].cores, [2, 4]);
  assert.equal(section.kvmGid, 105);
  assert.deepEqual({ ...section.nodeSelector }, windows.nodeSelector);
  assert.ok(parse({ ...windows, canary: { intervalSeconds: 300, deadlineSeconds: 240, bootTimeoutSeconds: 90 } }).windows!.enabled);
});

test('sandbox.windows: absent or off turns Windows off with no error', () => {
  assert.equal(parse(undefined).windows, undefined);
  assert.deepEqual(parse({ enabled: false }).windows, { enabled: false });
  assert.deepEqual(parse({ ...windows, enabled: false }).windows, { enabled: false });
});

test('sandbox.windows: an invalid enabled block turns off Windows alone and names the field', () => {
  for (const [fields, field] of [
    [{ enabled: 'yes' }, 'enabled'],
    [{ kvmGid: 0 }, 'kvmGid'],
    [{ kvmGid: '105' }, 'kvmGid'],
    [{ nodeSelector: {} }, 'nodeSelector'],
    [{ nodeSelector: { 'kubernetes.io/hostname': 'workstation' } }, 'nodeSelector'],
    [{ nodeSelector: { ...windows.nodeSelector, 'kubernetes.io/arch': 'arm64' } }, 'nodeSelector'],
    [{ nodeSelector: { ...windows.nodeSelector, 'bad key!': 'x' } }, 'nodeSelector'],
    [{ kvmResourceName: 'kvm' }, 'kvmResourceName'],
    [{ kvmResourceName: 'kubernetes.io/kvm' }, 'kvmResourceName'],
    [{ profiles: undefined }, 'profiles'],
    [{ profiles: { ...windows.profiles, 'win2025-dev': client } }, 'profiles'],
    [{ profiles: {} }, 'profiles.win11-dev'],
    [{ profiles: { 'win11-dev': { ...client, image: 'registry.example/orbit/win11:latest' } } }, 'profiles.win11-dev.image'],
    [{ profiles: { 'win11-dev': { ...client, image: 'win11@sha256:' + 'c'.repeat(64) } } }, 'profiles.win11-dev.image'],
    [{ profiles: { 'win11-dev': { ...client, memoryMiB: 16384 } } }, 'profiles.win11-dev.memoryMiB'],
    [{ profiles: { ...windows.profiles, 'win11-dev': { ...client, ephemeralMiB: 8192 } } }, 'profiles.win11-dev.ephemeralMiB'],
    [{ profiles: { ...windows.profiles, 'win11-dev': { ...client, guestCpus: 8 } } }, 'profiles.win11-dev.guestCpus'],
    [{ profiles: { ...windows.profiles, 'win11-dev': { ...client, guestMemoryMiB: undefined } } }, 'profiles.win11-dev.guestMemoryMiB'],
    [{ profiles: { ...windows.profiles, 'win11-dev': { ...client, tpm: false } } }, 'profiles.win11-dev.tpm'],
    [{ profiles: { ...windows.profiles, 'win11-dev': { ...client, secureBoot: undefined } } }, 'profiles.win11-dev.secureBoot'],
    ...[4, [], [4], [4, 2], [2, 2], [2, 8], [2, 4, 4]].map(cores => [{ profiles: { 'win11-dev': { ...client, cores } } }, 'profiles.win11-dev.cores'] as const),
    [{ canary: { deadlineSeconds: 60 } }, 'canary.deadlineSeconds'],
    [{ canary: { intervalSeconds: 0 } }, 'canary.intervalSeconds'],
    [{ canary: 'often' }, 'canary'],
  ] as const) {
    const sandbox = parse({ ...windows, ...fields }, { android });
    const section = sandbox.windows!;
    assert.ok(!section.enabled, JSON.stringify(fields));
    assert.ok(section.error?.startsWith(`sandbox.windows.${field}: `), `${JSON.stringify(fields)}: ${section.error}`);
    assert.ok(sandbox.android?.enabled, 'Android is unaffected');
    assert.equal(sandbox.runtimeClass, testManagedRunnerProfile({ sandbox: true }).sandbox!.runtimeClass, 'Linux is unaffected');
  }
  assert.deepEqual(parse('on').windows, { enabled: false, error: 'sandbox.windows.configuration: must be an object' });
});

test('sandbox.android errors leave a valid sandbox.windows enabled', () => {
  const sandbox = parse(windows, { android: { ...android, kvmGid: 0 } });
  assert.ok(!sandbox.android!.enabled);
  assert.ok(sandbox.windows!.enabled);
});
