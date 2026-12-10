import assert from 'node:assert/strict';
import test from 'node:test';
import { GITHUB_RELEASES_URL, IOS_APP_STORE_URL } from '@orbit/shared';
import { ClientsService, parseClientsManifest } from './clients.service';

const VALID_MANIFEST = {
  schemaVersion: 1,
  updatedAt: '2026-12-08T10:00:00Z',
  ios: {
    appStoreUrl: IOS_APP_STORE_URL,
    minOs: 'iOS 17+',
  },
  channels: {
    stable: {
      version: '0.2.1',
      tag: 'v0.2.1',
      publishedAt: '2026-12-08T10:00:00Z',
      releaseNotesUrl: 'https://github.com/jianghailong-xy/orbit/releases/tag/v0.2.1',
      macos: {
        version: '0.2.1',
        tag: 'v0.2.1',
        url: 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg',
        filename: 'Orbitd-v0.2.1-arm64.dmg',
        sizeBytes: 18_400_000,
        sha256: 'a'.repeat(64),
        arch: 'arm64',
        minOs: 'macOS 14+',
      },
      android: {
        version: '0.2.1',
        tag: 'v0.2.1',
        url: 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
        filename: 'orbit-android-0.2.1.apk',
        sizeBytes: 14_200_000,
        sha256: 'b'.repeat(64),
        minOs: 'Android 10+',
      },
    },
    beta: {
      version: '0.2.2-beta.2',
      tag: 'v0.2.2-beta.2',
      publishedAt: '2026-12-10T10:00:00Z',
      releaseNotesUrl: 'https://github.com/jianghailong-xy/orbit/releases/tag/v0.2.2-beta.2',
      macos: {
        version: '0.2.2-beta.2',
        tag: 'v0.2.2-beta.2',
        url: 'https://dl.orbitd.io/macos/v0.2.2-beta.2/Orbitd-v0.2.2-beta.2-arm64.dmg',
        filename: 'Orbitd-v0.2.2-beta.2-arm64.dmg',
        sizeBytes: 18_500_000,
        sha256: 'c'.repeat(64),
      },
      android: null,
    },
  },
};

test('parseClientsManifest exposes only the stable channel and drops non-https artifact URLs', () => {
  const parsed = parseClientsManifest(VALID_MANIFEST);
  assert.ok(parsed);
  assert.equal(parsed.source, 'manifest');
  assert.equal(parsed.stable?.tag, 'v0.2.1');
  assert.equal(parsed.ios.appStoreUrl, IOS_APP_STORE_URL);
  assert.equal('beta' in parsed, false);

  const tampered = structuredClone(VALID_MANIFEST);
  tampered.channels.stable.macos.url = 'javascript:alert(1)';
  const safe = parseClientsManifest(tampered);
  assert.equal(safe?.stable?.macos, null);
  assert.equal(safe?.stable?.android?.tag, 'v0.2.1');
});

test('ClientsService caches manifest responses and keeps the last good copy on transient failure', async () => {
  let clock = 1_000;
  let calls = 0;
  let failNext = false;

  const service = new ClientsService(
    async () => {
      calls += 1;
      if (failNext) throw new Error('network down');
      return new Response(JSON.stringify(VALID_MANIFEST), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    'https://dl.orbitd.io/clients.json',
    () => clock,
  );

  const first = await service.getLatest();
  assert.equal(first.source, 'manifest');
  assert.equal(first.stable?.tag, 'v0.2.1');
  assert.equal(calls, 1);

  // Within the 60s TTL, cached response is served without another fetch.
  clock += 30_000;
  const cached = await service.getLatest();
  assert.equal(cached.stable?.tag, 'v0.2.1');
  assert.equal(calls, 1);

  // After TTL expires, a network failure falls back to the last good copy rather than throwing.
  clock += 40_000;
  failNext = true;
  const stale = await service.getLatest();
  assert.equal(stale.source, 'manifest');
  assert.equal(stale.stable?.tag, 'v0.2.1');
  assert.equal(calls, 2);
});

test('ClientsService returns static App Store + GitHub Releases fallback when manifest is absent', async () => {
  const service = new ClientsService(
    async () => new Response('Not Found', { status: 404 }),
    'https://dl.orbitd.io/clients.json',
    () => 1_000,
  );
  const res = await service.getLatest();
  assert.equal(res.source, 'fallback');
  assert.equal(res.stable, null);
  assert.equal(res.ios.appStoreUrl, IOS_APP_STORE_URL);
  assert.equal(res.releasesUrl, GITHUB_RELEASES_URL);
});
