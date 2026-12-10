#!/usr/bin/env node
/**
 * Merges one release's Android update manifest into the published Cloudflare R2 feed
 * (`https://dl.orbitd.io/android/feed.json`), which installed Android apps read for in-app updates.
 *
 * Each entry matches Android's `UpdateManifest` schema with `apkUrl` pointing directly at
 * `https://dl.orbitd.io/android/<tag>/<apkName>` (never GitHub). Entries are sorted by
 * `versionCode` descending; a repeat run for the same tag replaces that tag's entry cleanly, and
 * `updatedAt` stays unchanged when nothing changed so callers can skip no-op uploads.
 *
 *   node scripts/android-feed.mjs merge \
 *     --feed feed.json --tag v0.2.2 --identity android-identity.json \
 *     --apk orbit-android-0.2.2.apk --notes-file release-notes/0.2.2.md \
 *     --base-url https://dl.orbitd.io --out merged.json
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BASE_URL = 'https://dl.orbitd.io';
const HEX64 = /^[0-9a-f]{64}$/;
const MAX_NOTES_BYTES = 16_000;

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function normalizeDigest(value) {
  return String(value ?? '').replace(/:/g, '').toLowerCase();
}

function trimNotes(text) {
  const buf = Buffer.from(String(text ?? '').trim(), 'utf8');
  if (buf.length <= MAX_NOTES_BYTES) return buf.toString('utf8');
  return buf.subarray(0, MAX_NOTES_BYTES).toString('utf8').replace(/\uFFFD+$/, '').trimEnd() + '\n';
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Builds a validated UpdateManifest entry pointing at Cloudflare R2 (`dl.orbitd.io`). */
export function buildAndroidFeedEntry({ tag, identity, apkPath, notes, baseUrl = DEFAULT_BASE_URL, publishedAt }) {
  const versionName = identity.versionName;
  const versionCode = Number(identity.versionCode);
  if (!tag || tag !== `v${versionName}`) {
    throw new Error(`tag ${tag} does not match identity versionName ${versionName}`);
  }
  if (!Number.isInteger(versionCode) || versionCode < 1) {
    throw new Error(`invalid versionCode: ${identity.versionCode}`);
  }
  const actualSha = sha256File(apkPath);
  const expectedSha = normalizeDigest(identity.apkSha256);
  const certSha = normalizeDigest(identity.certificateSha256);
  if (actualSha !== expectedSha) {
    throw new Error(`APK sha256 ${actualSha} does not match identity ${expectedSha}`);
  }
  if (!HEX64.test(certSha)) {
    throw new Error(`invalid certificateSha256: ${identity.certificateSha256}`);
  }
  const apkName = path.basename(apkPath);
  const apkSize = statSync(apkPath).size;
  const root = baseUrl.replace(/\/+$/, '');
  return {
    schemaVersion: 1,
    tag,
    prerelease: tag.includes('-'),
    applicationId: identity.applicationId,
    versionName,
    versionCode,
    minSdk: Number(identity.minSdk ?? 29),
    apkName,
    apkUrl: `${root}/android/${encodeURIComponent(tag)}/${encodeURIComponent(apkName)}`,
    apkSize,
    sha256: actualSha,
    certSha256: certSha,
    sourceSha: identity.sourceSha ?? '',
    publishedAt: publishedAt || new Date().toISOString(),
    notes: trimNotes(notes),
  };
}

/** Merges `entry` into `existing` feed, replacing same-tag entry and keeping newest versionCode first. */
export function mergeAndroidFeed(existing, entry) {
  if (!entry?.tag || !Number.isInteger(entry.versionCode)) {
    throw new Error('entry requires tag and integer versionCode');
  }
  const prevReleases = Array.isArray(existing?.releases) ? existing.releases : [];
  const prevSame = prevReleases.find((r) => r.tag === entry.tag);
  const normalizedEntry =
    prevSame &&
    sameJson(
      { ...prevSame, publishedAt: '' },
      { ...entry, publishedAt: '' },
    )
      ? prevSame
      : entry;

  const merged = [
    normalizedEntry,
    ...prevReleases.filter((r) => r.tag !== entry.tag),
  ].sort((a, b) => Number(b.versionCode) - Number(a.versionCode) || String(b.tag).localeCompare(String(a.tag)));

  const unchanged =
    existing &&
    existing.schemaVersion === 1 &&
    sameJson(prevReleases, merged);

  return {
    schemaVersion: 1,
    updatedAt: unchanged ? existing.updatedAt : normalizedEntry.publishedAt,
    releases: merged,
  };
}

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

export function main(args) {
  if (args[0] !== 'merge') {
    console.error(
      'usage: android-feed.mjs merge --feed <existing.json> --tag <vX.Y.Z> --identity <identity.json> ' +
        '--apk <file.apk> --out <merged.json> [--notes-file <notes.md>] [--base-url <https://dl.orbitd.io>] [--published-at <iso>]',
    );
    return 2;
  }
  const feedPath = option(args, '--feed');
  const tag = option(args, '--tag');
  const identityPath = option(args, '--identity');
  const apkPath = option(args, '--apk');
  const out = option(args, '--out');
  if (!feedPath || !tag || !identityPath || !apkPath || !out) return main([]);

  const notesFile = option(args, '--notes-file');
  const baseUrl = option(args, '--base-url') || DEFAULT_BASE_URL;
  const publishedAt = option(args, '--published-at') || new Date().toISOString();

  const existing = existsSync(feedPath) ? JSON.parse(readFileSync(feedPath, 'utf8')) : null;
  const identity = JSON.parse(readFileSync(identityPath, 'utf8'));
  const notes = notesFile && existsSync(notesFile) ? readFileSync(notesFile, 'utf8') : '';

  const entry = buildAndroidFeedEntry({ tag, identity, apkPath, notes, baseUrl, publishedAt });
  const merged = mergeAndroidFeed(existing, entry);
  writeFileSync(out, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(`android/feed.json: ${merged.releases.length} releases, newest ${merged.releases[0].tag} (${merged.releases[0].versionCode})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`✗ ${error.message}`);
    process.exitCode = 1;
  }
}
