import assert from 'node:assert/strict';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { parseManagedRunnerProfile } from './managed-runner-profile';

const image = { image: 'registry.example/orbit/phone@sha256:' + 'a'.repeat(64), adbKeySecret: 'phone-v1',
  cpuMillis: 2000, cpuLimitMillis: 4000, memoryMiB: 8192, ephemeralMiB: 2048 };
const android = { enabled: true, kvmGid: 108, kvmResourceName: 'devices.kubevirt.io/kvm',
  nodeSelector: { 'kubernetes.io/hostname': 'workstation' }, profiles: { 'api36-phone': image, 'api36-tablet': image } };

test('the managed-runner parser isolates Android configuration errors and supplies canary defaults', () => {
  const parent = testManagedRunnerProfile({ sandbox: true });
  for (const [fields, problem] of [
    [{}, null],
    [{ enabled: false }, null],
    [{ enabled: 'yes' }, 'enabled'],
    [{ kvmGid: 0 }, 'kvmGid'],
    [{ nodeSelector: {} }, 'nodeSelector'],
    [{ kvmResourceName: 'kvm' }, 'kvmResourceName'],
    [{ profiles: { ...android.profiles, other: image } }, 'profiles'],
    [{ profiles: { 'api36-phone': image } }, 'api36-tablet'],
    [{ profiles: { ...android.profiles, 'api36-phone': { ...image, memoryMiB: 4096 } } }, 'memoryMiB'],
    [{ profiles: { ...android.profiles, 'api36-phone': { ...image, image: 'registry.example/phone:latest' } } }, 'image'],
    [{ canary: { deadlineSeconds: 120 } }, 'deadlineSeconds'],
  ] as const) {
    const parsed = parseManagedRunnerProfile({ ...parent, sandbox: { ...parent.sandbox, android: { ...android, ...fields } } });
    assert.ok(parsed.ok && parsed.profile.backend !== 'docker');
    const section = parsed.profile.sandbox!.android!;
    if (problem) {
      assert.ok(!section.enabled && section.error?.includes(problem));
    } else if ('enabled' in fields) {
      assert.deepEqual(section, { enabled: false });
    } else {
      assert.ok(section.enabled);
      assert.deepEqual(section.canary, { intervalSeconds: 600, deadlineSeconds: 180, bootTimeoutSeconds: 120 });
    }
  }
});
