#!/usr/bin/env node
/**
 * Lists the runner assets a release's version.json names, and with --require-all refuses one that leaves out a
 * platform scripts/build-binaries.sh builds: every runner platform, and the Windows launcher beside orbit.exe.
 * Each named file has to be in the directory too; supply-chain.mjs `verify` checks its sha256.
 *
 *   node scripts/check-runner-assets.mjs <dir holding version.json> [--require-all]
 *
 * release.yml runs it with --require-all on the binaries it built, so a release cannot silently lose a platform;
 * verify-release.yml runs it without, since releases before Windows publish no Windows assets.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

const RUNNER_ASSET_KEYS = [
  'linux-x64', 'linux-arm64', 'darwin-x64', 'darwin-arm64',
  'windows-x64', 'windows-arm64', 'launcher-windows-x64', 'launcher-windows-arm64',
];

const [dir, ...flags] = process.argv.slice(2);
if (!dir) {
  console.error('usage: check-runner-assets.mjs <dir> [--require-all]');
  process.exit(2);
}
const manifest = JSON.parse(readFileSync(path.join(dir, 'version.json'), 'utf8'));
const assets = manifest.assets ?? {};
const problems = [];
for (const [key, asset] of Object.entries(assets).sort(([a], [b]) => a.localeCompare(b))) {
  console.log(`${key}\t${asset.file}\t${asset.sha256}`);
  if (!existsSync(path.join(dir, asset.file))) problems.push(`version.json names ${asset.file}, which ${dir} does not hold`);
}
if (flags.includes('--require-all')) {
  for (const key of RUNNER_ASSET_KEYS) {
    if (assets[key]?.file !== `orbit-${key}.gz`) problems.push(`version.json names no orbit-${key}.gz for ${key}`);
  }
}
for (const problem of problems) console.error(`error: ${problem}`);
process.exit(problems.length ? 1 : 0);
