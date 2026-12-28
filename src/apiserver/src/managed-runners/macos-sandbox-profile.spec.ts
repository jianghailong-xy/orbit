import assert from 'node:assert/strict';
import { test } from 'node:test';

import { uuidToBase62 } from '@orbit/shared';

import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import { parseManagedRunnerProfile } from './managed-runner-profile';

const OWNER = '0194d1f0-0000-7000-8000-000000000001';
const mac = { name: 'mac-mini-1', url: 'http://10.66.0.5:8790', tokenSecret: '/etc/orbit/mac-mini-1.token' };
const macos = testMacosProfile(OWNER, [mac]);

function parse(section: unknown, extra: Record<string, unknown> = {}) {
  const parent = testManagedRunnerProfile({ sandbox: true });
  const parsed = parseManagedRunnerProfile({ ...parent, sandbox: { ...parent.sandbox, ...extra, ...(section === undefined ? {} : { macos: section }) } });
  assert.ok(parsed.ok && parsed.profile.backend !== 'docker', parsed.ok ? '' : parsed.problems.join('; '));
  return parsed.profile.sandbox!;
}

test('sandbox.macos: a valid block, the owner in either spelling, and the canary defaults', () => {
  assert.deepEqual(parse({ ...macos, canary: undefined }).macos, macos);
  assert.deepEqual(parse({ ...macos, ownerAccountId: uuidToBase62(OWNER) }).macos, macos);
  for (const url of ['https://mac.example.com', 'http://192.168.1.20:8790', 'http://100.64.0.9:8790', 'http://127.0.0.1:1']) {
    assert.ok(parse({ ...macos, hosts: [{ ...mac, url }] }).macos!.enabled, url);
  }
});

test('sandbox.macos: absent or off turns macOS off with no error', () => {
  assert.equal(parse(undefined).macos, undefined);
  assert.deepEqual(parse({ enabled: false }).macos, { enabled: false });
  assert.deepEqual(parse({ ...macos, enabled: false }).macos, { enabled: false });
});

test('sandbox.macos: an invalid enabled block turns off macOS alone and names the field', () => {
  const image = macos.profiles['macos26-dev'];
  for (const [fields, field] of [
    [{ enabled: 'yes' }, 'enabled'],
    [{ ownerAccountId: undefined }, 'ownerAccountId'],
    [{ ownerAccountId: '' }, 'ownerAccountId'],
    [{ ownerAccountId: 'someone@example.invalid' }, 'ownerAccountId'],
    [{ hosts: undefined }, 'hosts'],
    [{ hosts: [] }, 'hosts'],
    [{ hosts: [mac, { ...mac, url: 'http://10.66.0.6:8790' }] }, 'hosts'],
    [{ hosts: [mac, { ...mac, name: 'mac-mini-2' }] }, 'hosts'],
    [{ hosts: [{ ...mac, name: 'Mac mini' }] }, 'hosts[0].name'],
    [{ hosts: [{ ...mac, url: 'ftp://10.66.0.5' }] }, 'hosts[0].url'],
    [{ hosts: [{ ...mac, url: 'http://mac.example.com:8790' }] }, 'hosts[0].url'],
    [{ hosts: [{ ...mac, url: 'http://17.0.0.1:8790' }] }, 'hosts[0].url'],
    [{ hosts: [{ ...mac, url: 'https://u:p@mac.example.com' }] }, 'hosts[0].url'],
    [{ hosts: [{ ...mac, url: 'https://mac.example.com/v1' }] }, 'hosts[0].url'],
    [{ hosts: [{ ...mac, tokenSecret: 'token' }] }, 'hosts[0].tokenSecret'],
    [{ profiles: undefined }, 'profiles'],
    [{ profiles: {} }, 'profiles.macos26-dev'],
    [{ profiles: { ...macos.profiles, 'macos15-dev': image } }, 'profiles'],
    [{ profiles: { 'macos26-dev': { ...image, image: 'registry.example/macos26:latest' } } }, 'profiles.macos26-dev.image'],
    [{ profiles: { 'macos26-dev': { ...image, guestCpus: 8 } } }, 'profiles.macos26-dev.guestCpus'],
    [{ profiles: { 'macos26-dev': { ...image, guestMemoryMiB: 8192 } } }, 'profiles.macos26-dev.guestMemoryMiB'],
    [{ canary: { deadlineSeconds: 0 } }, 'canary.deadlineSeconds'],
    [{ canary: 'often' }, 'canary'],
  ] as const) {
    const sandbox = parse({ ...macos, ...fields }, { android: testAndroidProfile(), windows: testWindowsProfile() });
    const section = sandbox.macos!;
    assert.ok(!section.enabled, JSON.stringify(fields));
    assert.ok(section.error?.startsWith(`sandbox.macos.${field}: `), `${JSON.stringify(fields)}: ${section.error}`);
    assert.ok(sandbox.android?.enabled && sandbox.windows?.enabled, 'Android and Windows are unaffected');
    assert.equal(sandbox.runtimeClass, testManagedRunnerProfile({ sandbox: true }).sandbox!.runtimeClass, 'Linux is unaffected');
  }
  assert.deepEqual(parse('on').macos, { enabled: false, error: 'sandbox.macos.configuration: must be an object' });
});

test('sandbox.android and sandbox.windows errors leave a valid sandbox.macos enabled', () => {
  const sandbox = parse(macos, { android: { ...testAndroidProfile(), kvmGid: 0 }, windows: { ...testWindowsProfile(), kvmGid: 0 } });
  assert.ok(!sandbox.android!.enabled && !sandbox.windows!.enabled);
  assert.ok(sandbox.macos!.enabled);
});
