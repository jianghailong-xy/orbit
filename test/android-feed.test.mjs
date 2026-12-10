import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { main, mergeAndroidFeed } from '../scripts/android-feed.mjs';

test('mergeAndroidFeed orders newest versionCode first and stays idempotent on repeat runs', () => {
  const r1 = {
    schemaVersion: 1,
    tag: 'v0.2.1',
    prerelease: false,
    applicationId: 'io.orbitd.android',
    versionName: '0.2.1',
    versionCode: 20288,
    minSdk: 29,
    apkName: 'orbit-android-0.2.1.apk',
    apkUrl: 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
    apkSize: 14_200_000,
    sha256: 'a'.repeat(64),
    certSha256: 'b'.repeat(64),
    sourceSha: 'c'.repeat(40),
    publishedAt: '2026-12-09T13:54:52Z',
    notes: 'Stable 0.2.1',
  };
  const r2 = {
    ...r1,
    tag: 'v0.2.2-beta.5',
    prerelease: true,
    versionName: '0.2.2-beta.5',
    versionCode: 20400,
    apkName: 'orbit-android-0.2.2-beta.5.apk',
    apkUrl: 'https://dl.orbitd.io/android/v0.2.2-beta.5/orbit-android-0.2.2-beta.5.apk',
    publishedAt: '2026-12-10T10:00:00Z',
    notes: 'Beta 5',
  };

  const first = mergeAndroidFeed(null, r1);
  assert.equal(first.releases.length, 1);
  assert.equal(first.releases[0].tag, 'v0.2.1');

  const second = mergeAndroidFeed(first, r2);
  assert.deepEqual(second.releases.map((r) => r.tag), ['v0.2.2-beta.5', 'v0.2.1']);

  // Publishing an older release later keeps the newer versionCode first.
  const older = mergeAndroidFeed(second, { ...r1, tag: 'v0.2.0', versionName: '0.2.0', versionCode: 20100 });
  assert.deepEqual(older.releases.map((r) => r.tag), ['v0.2.2-beta.5', 'v0.2.1', 'v0.2.0']);

  // Repeating the exact same release with a newer clock keeps updatedAt identical.
  const repeat = mergeAndroidFeed(second, { ...r2, publishedAt: '2026-12-11T00:00:00Z' });
  assert.deepEqual(repeat, second);
});

test('CLI merge verifies APK digest against identity.json and writes dl.orbitd.io apkUrl', () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'android-feed-'));
  try {
    const apk = path.join(dir, 'orbit-android-0.2.1.apk');
    const identity = path.join(dir, 'android-identity.json');
    const notes = path.join(dir, 'notes.md');
    const feed = path.join(dir, 'feed.json');
    const out1 = path.join(dir, 'out1.json');
    const out2 = path.join(dir, 'out2.json');

    const bytes = Buffer.from('signed-apk-bytes');
    writeFileSync(apk, bytes);
    writeFileSync(notes, 'Release notes for 0.2.1\n');
    writeFileSync(
      identity,
      JSON.stringify({
        applicationId: 'io.orbitd.android',
        versionName: '0.2.1',
        versionCode: 20288,
        minSdk: 29,
        sourceSha: '1'.repeat(40),
        apkSha256: createHash('sha256').update(bytes).digest('hex'),
        certificateSha256: '15:35:CC:47:8F:09:A4:20:95:85:51:85:69:42:8C:9A:0F:12:BD:14:AD:D7:30:9F:BA:35:47:60:9C:A8:23:10',
      }),
    );

    const code1 = main([
      'merge',
      '--feed',
      feed,
      '--tag',
      'v0.2.1',
      '--identity',
      identity,
      '--apk',
      apk,
      '--notes-file',
      notes,
      '--published-at',
      '2026-12-09T13:54:52Z',
      '--out',
      out1,
    ]);
    assert.equal(code1, 0);
    const parsed = JSON.parse(readFileSync(out1, 'utf8'));
    assert.equal(parsed.releases[0].apkUrl, 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk');
    assert.equal(parsed.releases[0].prerelease, false);
    assert.equal(parsed.releases[0].certSha256, '1535cc478f09a4209585518569428c9a0f12bd14add7309fba3547609ca82310');

    const code2 = main([
      'merge',
      '--feed',
      out1,
      '--tag',
      'v0.2.1',
      '--identity',
      identity,
      '--apk',
      apk,
      '--notes-file',
      notes,
      '--published-at',
      '2026-12-10T13:54:52Z',
      '--out',
      out2,
    ]);
    assert.equal(code2, 0);
    assert.equal(readFileSync(out2, 'utf8'), readFileSync(out1, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
