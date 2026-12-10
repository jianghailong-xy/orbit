import assert from 'node:assert/strict';
import test from 'node:test';
import { IOS_APP_STORE_URL } from '@orbit/shared';
import {
  ClientsService,
  parseClientsManifest,
  parseStableAndroidFromFeed,
  parseStableMacosFromAppcast,
} from './clients.service';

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
      macos: {
        version: '0.2.1',
        tag: 'v0.2.1',
        url: 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg',
        filename: 'Orbitd-v0.2.1-arm64.dmg',
        sizeBytes: 48_710_106,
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
      macos: {
        version: '0.2.2-beta.2',
        tag: 'v0.2.2-beta.2',
        url: 'https://dl.orbitd.io/macos/v0.2.2-beta.2/Orbitd-v0.2.2-beta.2-arm64.dmg',
        filename: 'Orbitd-v0.2.2-beta.2-arm64.dmg',
        sizeBytes: 48_800_000,
        sha256: 'c'.repeat(64),
      },
      android: null,
    },
  },
};

const SAMPLE_APPCAST = `<?xml version="1.0" standalone="yes"?>
<rss xmlns:sparkle="http://www.andymatuschak.org/xml-namespaces/sparkle" version="2.0">
  <channel>
    <title>Orbitd</title>
    <item>
      <title>0.2.2-beta.1</title>
      <pubDate>Thu, 10 Dec 2026 00:41:35 +0000</pubDate>
      <sparkle:channel>beta</sparkle:channel>
      <sparkle:shortVersionString>0.2.2-beta.1</sparkle:shortVersionString>
      <enclosure url="https://dl.orbitd.io/macos/v0.2.2-beta.1/Orbitd-v0.2.2-beta.1-arm64.zip" length="48278546"/>
    </item>
    <item>
      <title>0.2.1</title>
      <pubDate>Wed, 09 Dec 2026 13:54:52 +0000</pubDate>
      <sparkle:shortVersionString>0.2.1</sparkle:shortVersionString>
      <sparkle:minimumSystemVersion>14.0</sparkle:minimumSystemVersion>
      <enclosure url="https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.zip" length="48203495"/>
    </item>
  </channel>
</rss>`;

const SAMPLE_ANDROID_FEED = {
  schemaVersion: 1,
  updatedAt: '2026-12-10T10:00:00Z',
  releases: [
    {
      schemaVersion: 1,
      tag: 'v0.2.2-beta.4',
      prerelease: true,
      versionName: '0.2.2-beta.4',
      versionCode: 20390,
      apkName: 'orbit-android-0.2.2-beta.4.apk',
      apkUrl: 'https://dl.orbitd.io/android/v0.2.2-beta.4/orbit-android-0.2.2-beta.4.apk',
      apkSize: 15_000_000,
      sha256: 'd'.repeat(64),
      publishedAt: '2026-12-10T10:00:00Z',
    },
    {
      schemaVersion: 1,
      tag: 'v0.2.1',
      prerelease: false,
      versionName: '0.2.1',
      versionCode: 20288,
      apkName: 'orbit-android-0.2.1.apk',
      apkUrl: 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk',
      apkSize: 14_200_000,
      sha256: 'e'.repeat(64),
      publishedAt: '2026-12-09T13:54:52Z',
    },
  ],
};

test('parseClientsManifest exposes only the stable channel and accepts only dl.orbitd.io artifact URLs', () => {
  const parsed = parseClientsManifest(VALID_MANIFEST);
  assert.ok(parsed);
  assert.equal(parsed.source, 'manifest');
  assert.equal(parsed.stable?.tag, 'v0.2.1');
  assert.equal(parsed.ios.appStoreUrl, IOS_APP_STORE_URL);
  assert.equal('beta' in parsed, false);

  // Non-dl.orbitd.io URLs (including GitHub or javascript:) are refused.
  const tampered = structuredClone(VALID_MANIFEST);
  tampered.channels.stable.macos.url = 'https://github.com/jianghailong-xy/orbit/releases/download/v0.2.1/Orbitd.dmg';
  const safe = parseClientsManifest(tampered);
  assert.equal(safe?.stable?.macos, null);
  assert.equal(safe?.stable?.android?.tag, 'v0.2.1');
});

test('parseStableMacosFromAppcast skips beta entries and derives the dl.orbitd.io DMG URL', () => {
  const entry = parseStableMacosFromAppcast(SAMPLE_APPCAST);
  assert.ok(entry);
  assert.equal(entry.tag, 'v0.2.1');
  assert.equal(entry.macos.url, 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg');
  assert.equal(entry.macos.filename, 'Orbitd-v0.2.1-arm64.dmg');
  assert.equal(entry.macos.minOs, 'macOS 14+');
});

test('parseStableAndroidFromFeed skips beta entries and reads stable dl.orbitd.io APK', () => {
  const entry = parseStableAndroidFromFeed(SAMPLE_ANDROID_FEED);
  assert.ok(entry);
  assert.equal(entry.tag, 'v0.2.1');
  assert.equal(entry.android.url, 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk');
  assert.equal(entry.android.sizeBytes, 14_200_000);
});

test('ClientsService falls back to dl.orbitd.io/appcast.xml and android/feed.json when clients.json is 404', async () => {
  const service = new ClientsService(
    async (url, init) => {
      if (url.endsWith('/clients.json')) return new Response('Not Found', { status: 404 });
      if (url.endsWith('/appcast.xml')) return new Response(SAMPLE_APPCAST, { status: 200 });
      if (url.endsWith('.dmg') && init.method === 'HEAD') {
        return new Response(null, { status: 200, headers: { 'content-length': '48710106' } });
      }
      if (url.endsWith('/android/feed.json')) {
        return new Response(JSON.stringify(SAMPLE_ANDROID_FEED), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    },
    'https://dl.orbitd.io/clients.json',
    () => 1_000,
  );

  const res = await service.getLatest();
  assert.equal(res.source, 'feeds');
  assert.equal(res.stable?.tag, 'v0.2.1');
  assert.equal(res.stable?.macos?.url, 'https://dl.orbitd.io/macos/v0.2.1/Orbitd-v0.2.1-arm64.dmg');
  assert.equal(res.stable?.macos?.sizeBytes, 48_710_106);
  assert.equal(res.stable?.android?.url, 'https://dl.orbitd.io/android/v0.2.1/orbit-android-0.2.1.apk');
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

  clock += 30_000;
  const cached = await service.getLatest();
  assert.equal(cached.stable?.tag, 'v0.2.1');
  assert.equal(calls, 1);

  clock += 40_000;
  failNext = true;
  const stale = await service.getLatest();
  assert.equal(stale.source, 'manifest');
  assert.equal(stale.stable?.tag, 'v0.2.1');
});

test('ClientsService returns App Store fallback when all dl.orbitd.io endpoints are unreachable', async () => {
  const service = new ClientsService(
    async () => new Response('Not Found', { status: 404 }),
    'https://dl.orbitd.io/clients.json',
    () => 1_000,
  );
  const res = await service.getLatest();
  assert.equal(res.source, 'fallback');
  assert.equal(res.stable, null);
  assert.equal(res.ios.appStoreUrl, IOS_APP_STORE_URL);
});
