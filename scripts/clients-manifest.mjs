#!/usr/bin/env node
/**
 * Merges one release's client download artifacts into the published Cloudflare R2 manifest
 * (`https://dl.orbitd.io/clients.json`), keeping `stable` and `beta` channels separate.
 *
 * - Stable tags (`vX.Y.Z`, no `-`) update `channels.stable` and never drop `channels.beta`.
 * - Pre-release tags (`vX.Y.Z-beta.N`) update `channels.beta` and never touch `channels.stable`.
 * - Out-of-order / re-run workflows for an older version never regress a channel.
 * - If a tag skips Android (e.g. commit already published under another tag), the channel keeps its
 *   existing Android entry rather than clearing it.
 *
 *   node scripts/clients-manifest.mjs merge \
 *     --manifest clients.json --tag v0.2.1 --repository jianghailong-xy/orbit \
 *     --base-url https://dl.orbitd.io --macos-dmg Orbitd-v0.2.1-arm64.dmg \
 *     [--android-apk orbit-android-0.2.1.apk] --out merged.json
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const IOS_APP_STORE_URL = 'https://apps.apple.com/app/id6787379959';
export const IOS_MIN_OS = 'iOS 17+';
export const MACOS_MIN_OS = 'macOS 14+';
export const ANDROID_MIN_OS = 'Android 10+';
export const DEFAULT_BASE_URL = 'https://dl.orbitd.io';
export const DEFAULT_REPOSITORY = 'jianghailong-xy/orbit';

/** Stable (`vX.Y.Z`) vs beta (`vX.Y.Z-beta.N`). */
export function channelForVersion(version) {
  return version.includes('-') ? 'beta' : 'stable';
}

function parseSemver(version) {
  const clean = version.replace(/^v/, '');
  const [core, ...preParts] = clean.split('-');
  const [major = 0, minor = 0, patch = 0] = core.split('.').map((n) => Number(n));
  if (![major, minor, patch].every(Number.isFinite)) {
    throw new Error(`Invalid version: ${version}`);
  }
  const pre = preParts.length > 0 ? preParts.join('-').split('.') : [];
  return { major, minor, patch, pre };
}

/** Standard SemVer ordering: 0.2.1 < 0.2.2-beta.1 < 0.2.2-beta.2 < 0.2.2-beta.10 < 0.2.2. */
export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (pa.major !== pb.major) return Math.sign(pa.major - pb.major);
  if (pa.minor !== pb.minor) return Math.sign(pa.minor - pb.minor);
  if (pa.patch !== pb.patch) return Math.sign(pa.patch - pb.patch);
  if (pa.pre.length === 0 && pb.pre.length === 0) return 0;
  if (pa.pre.length === 0) return 1;
  if (pb.pre.length === 0) return -1;
  for (let i = 0; i < Math.max(pa.pre.length, pb.pre.length); i += 1) {
    const x = pa.pre[i];
    const y = pb.pre[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return Math.sign(diff);
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else {
      const diff = x.localeCompare(y);
      if (diff !== 0) return Math.sign(diff);
    }
  }
  return 0;
}

function sha256File(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Merges `incoming` into `existing` (or creates a new v1 manifest when `existing` is null).
 * Returns the merged manifest object; preserves `existing.updatedAt` when nothing changed so
 * callers can compare serialized bytes to skip no-op uploads.
 */
export function mergeClientsManifest(existing, incoming) {
  if (!incoming?.tag || !incoming?.version) {
    throw new Error('incoming release requires tag and version');
  }
  const repository = incoming.repository || DEFAULT_REPOSITORY;
  const channel = channelForVersion(incoming.version);
  const now = incoming.publishedAt || new Date().toISOString();

  const ios = {
    appStoreUrl: incoming.ios?.appStoreUrl ?? existing?.ios?.appStoreUrl ?? IOS_APP_STORE_URL,
    minOs: incoming.ios?.minOs ?? existing?.ios?.minOs ?? IOS_MIN_OS,
  };

  const prevStable = existing?.channels?.stable ?? null;
  const prevBeta = existing?.channels?.beta ?? null;
  const current = channel === 'stable' ? prevStable : prevBeta;

  let nextChannel = current;
  const cmp = current ? compareSemver(incoming.version, current.version) : 1;
  if (cmp >= 0) {
    const candidate = {
      version: incoming.version,
      tag: incoming.tag,
      publishedAt: cmp === 0 && current?.publishedAt ? current.publishedAt : now,
      releaseNotesUrl: `https://github.com/${repository}/releases/tag/${incoming.tag}`,
      macos: incoming.macos ?? current?.macos ?? null,
      android: incoming.android ?? current?.android ?? null,
    };
    nextChannel = candidate;
  }

  const nextChannels = {
    stable: channel === 'stable' ? nextChannel : prevStable,
    beta: channel === 'beta' ? nextChannel : prevBeta,
  };

  const unchanged =
    existing &&
    existing.schemaVersion === 1 &&
    sameJson(existing.ios, ios) &&
    sameJson(existing.channels, nextChannels);

  return {
    schemaVersion: 1,
    updatedAt: unchanged ? existing.updatedAt : now,
    ios,
    channels: nextChannels,
  };
}

function option(args, name) {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
}

function buildArtifact(filePath, { tag, version, baseUrl, subdir, extra }) {
  const filename = path.basename(filePath);
  const sizeBytes = statSync(filePath).size;
  const sha256 = sha256File(filePath);
  const root = baseUrl.replace(/\/+$/, '');
  return {
    version,
    tag,
    url: `${root}/${subdir}/${encodeURIComponent(tag)}/${encodeURIComponent(filename)}`,
    filename,
    sizeBytes,
    sha256,
    ...extra,
  };
}

export function main(args) {
  if (args[0] !== 'merge') {
    console.error(
      'usage: clients-manifest.mjs merge --manifest <existing.json> --tag <vX.Y.Z> --out <merged.json> ' +
        '[--repository <owner/repo>] [--base-url <https://dl.orbitd.io>] [--macos-dmg <file>] [--android-apk <file>] [--published-at <iso>]',
    );
    return 2;
  }
  const manifestPath = option(args, '--manifest');
  const tag = option(args, '--tag');
  const out = option(args, '--out');
  if (!manifestPath || !tag || !out) return main([]);

  const version = tag.replace(/^v/, '');
  const repository = option(args, '--repository') || DEFAULT_REPOSITORY;
  const baseUrl = option(args, '--base-url') || DEFAULT_BASE_URL;
  const publishedAt = option(args, '--published-at') || new Date().toISOString();
  const macosDmg = option(args, '--macos-dmg');
  const androidApk = option(args, '--android-apk');

  const existing = existsSync(manifestPath) ? JSON.parse(readFileSync(manifestPath, 'utf8')) : null;
  const macos = macosDmg
    ? buildArtifact(macosDmg, { tag, version, baseUrl, subdir: 'macos', extra: { arch: 'arm64', minOs: MACOS_MIN_OS } })
    : null;
  const android = androidApk
    ? buildArtifact(androidApk, { tag, version, baseUrl, subdir: 'android', extra: { minOs: ANDROID_MIN_OS } })
    : null;

  const merged = mergeClientsManifest(existing, { tag, version, publishedAt, repository, macos, android });
  writeFileSync(out, `${JSON.stringify(merged, null, 2)}\n`);
  console.log(
    `clients.json: stable=${merged.channels.stable?.tag ?? 'none'} beta=${merged.channels.beta?.tag ?? 'none'}`,
  );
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
