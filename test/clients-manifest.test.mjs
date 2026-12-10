import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  IOS_APP_STORE_URL,
  channelForVersion,
  compareSemver,
  main,
  mergeClientsManifest,
} from '../scripts/clients-manifest.mjs';

test('channelForVersion separates stable and beta releases', () => {
  assert.equal(channelForVersion('0.2.1'), 'stable');
  assert.equal(channelForVersion('1.0.0'), 'stable');
  assert.equal(channelForVersion('0.2.2-beta.1'), 'beta');
  assert.equal(channelForVersion('0.2.2-beta.12'), 'beta');
});

test('compareSemver orders stable and beta tags accurately', () => {
  const ordered = [
    '0.1.261-beta.9',
    '0.1.261-beta.100',
    '0.2.0',
    '0.2.1',
    '0.2.2-beta.1',
    '0.2.2-beta.2',
    '0.2.2-beta.10',
    '0.2.2',
    '0.2.10',
    '1.0.0',
  ];
  for (let i = 0; i < ordered.length; i += 1) {
    assert.equal(compareSemver(ordered[i], ordered[i]), 0);
    for (let j = i + 1; j < ordered.length; j += 1) {
      assert.equal(compareSemver(ordered[i], ordered[j]), -1, `${ordered[i]} < ${ordered[j]}`);
      assert.equal(compareSemver(ordered[j], ordered[i]), 1, `${ordered[j]} > ${ordered[i]}`);
    }
  }
});

test('mergeClientsManifest keeps stable and beta channels isolated', () => {
  const macStable = {
    version: '0.2.1',
    tag: 'v0.2.1',
    url: 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg',
    filename: 'Orbitd-v0.2.1-arm64.dmg',
    sizeBytes: 18_400_000,
    sha256: 'a'.repeat(64),
    arch: 'arm64',
    minOs: 'macOS 14+',
  };
  const apkStable = {
    version: '0.2.1',
    tag: 'v0.2.1',
    url: 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
    filename: 'orbit-android-0.2.1.apk',
    sizeBytes: 14_200_000,
    sha256: 'b'.repeat(64),
    minOs: 'Android 10+',
  };

  const first = mergeClientsManifest(null, {
    tag: 'v0.2.1',
    version: '0.2.1',
    publishedAt: '2026-12-08T10:00:00Z',
    macos: macStable,
    android: apkStable,
  });

  assert.equal(first.schemaVersion, 1);
  assert.equal(first.ios.appStoreUrl, IOS_APP_STORE_URL);
  assert.equal(first.channels.stable.tag, 'v0.2.1');
  assert.equal(first.channels.beta, null);

  // Publishing a beta tag updates only beta and never touches stable.
  const macBeta = { ...macStable, version: '0.2.2-beta.2', tag: 'v0.2.2-beta.2' };
  const afterBeta = mergeClientsManifest(first, {
    tag: 'v0.2.2-beta.2',
    version: '0.2.2-beta.2',
    publishedAt: '2026-12-10T10:00:00Z',
    macos: macBeta,
    android: null,
  });

  assert.deepEqual(afterBeta.channels.stable, first.channels.stable);
  assert.equal(afterBeta.channels.beta.tag, 'v0.2.2-beta.2');

  // Re-running an older stable tag must not regress stable.
  const olderStable = mergeClientsManifest(afterBeta, {
    tag: 'v0.2.0',
    version: '0.2.0',
    publishedAt: '2026-12-11T00:00:00Z',
    macos: { ...macStable, version: '0.2.0', tag: 'v0.2.0' },
  });
  assert.equal(olderStable.channels.stable.tag, 'v0.2.1');
  assert.equal(olderStable.updatedAt, afterBeta.updatedAt);

  // A newer stable tag whose Android build was skipped preserves the previous stable APK.
  const macNext = { ...macStable, version: '0.2.2', tag: 'v0.2.2' };
  const afterNextStable = mergeClientsManifest(afterBeta, {
    tag: 'v0.2.2',
    version: '0.2.2',
    publishedAt: '2026-12-12T00:00:00Z',
    macos: macNext,
    android: null,
  });
  assert.equal(afterNextStable.channels.stable.tag, 'v0.2.2');
  assert.equal(afterNextStable.channels.stable.macos.tag, 'v0.2.2');
  assert.equal(afterNextStable.channels.stable.android.tag, 'v0.2.1');
  assert.equal(afterNextStable.channels.beta.tag, 'v0.2.2-beta.2');
});

test('CLI merge computes sha256/sizeBytes and is byte-identical on repeat merge', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'clients-manifest-'));
  try {
    const dmg = path.join(dir, 'Orbitd-v0.2.1-arm64.dmg');
    const apk = path.join(dir, 'orbit-android-0.2.1.apk');
    const manifest = path.join(dir, 'clients.json');
    const out1 = path.join(dir, 'merged1.json');
    const out2 = path.join(dir, 'merged2.json');

    writeFileSync(dmg, 'fake-dmg-bytes');
    writeFileSync(apk, 'fake-apk-bytes-longer');

    const code1 = main([
      'merge',
      '--manifest',
      manifest,
      '--tag',
      'v0.2.1',
      '--macos-dmg',
      dmg,
      '--android-apk',
      apk,
      '--published-at',
      '2026-12-08T10:00:00Z',
      '--out',
      out1,
    ]);
    assert.equal(code1, 0);
    const parsed = JSON.parse(readFileSync(out1, 'utf8'));
    assert.equal(parsed.channels.stable.macos.sizeBytes, Buffer.byteLength('fake-dmg-bytes'));
    assert.equal(
      parsed.channels.stable.macos.sha256,
      createHash('sha256').update('fake-dmg-bytes').digest('hex'),
    );
    assert.equal(
      parsed.channels.stable.macos.url,
      'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg',
    );
    assert.equal(
      parsed.channels.stable.android.url,
      'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
    );

    // Repeating the exact same merge with a newer clock produces identical bytes.
    const code2 = main([
      'merge',
      '--manifest',
      out1,
      '--tag',
      'v0.2.1',
      '--macos-dmg',
      dmg,
      '--android-apk',
      apk,
      '--published-at',
      '2026-12-09T10:00:00Z',
      '--out',
      out2,
    ]);
    assert.equal(code2, 0);
    assert.equal(readFileSync(out2, 'utf8'), readFileSync(out1, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
