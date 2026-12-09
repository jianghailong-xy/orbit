import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { WIKI_REPO_INDEX_VERSION, wikiRepoSnapshotIsCurrent } from '@orbit/shared';

/**
 * Which snapshot is held for skipping (contract `repoOps.indexVersion`): one decision, wikiRepoSnapshotSkipSha in
 * wiki-repo-ops.ts, and every job that asks a runner for a snapshot names its skipSha through it. A sender that read the
 * held sha by itself would skip an unchanged commit whatever indexer built its snapshot, and a space would keep an index
 * without the eight languages' symbols for as long as its default branch did not move.
 */

const SRC = path.resolve(__dirname, '../../../..', 'src/apiserver/src');

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(full);
    return entry.name.endsWith('.ts') && !entry.name.includes('.spec.') ? [full] : [];
  });
}

test('a snapshot is current from WIKI_REPO_INDEX_VERSION up; 0, unknown, is not', () => {
  assert.ok(WIKI_REPO_INDEX_VERSION >= 1);
  assert.equal(wikiRepoSnapshotIsCurrent(WIKI_REPO_INDEX_VERSION), true);
  assert.equal(wikiRepoSnapshotIsCurrent(WIKI_REPO_INDEX_VERSION + 1), true);
  for (const older of [WIKI_REPO_INDEX_VERSION - 1, 0, null, undefined]) assert.equal(wikiRepoSnapshotIsCurrent(older), false, String(older));
});

test('every snapshot sender names its skipSha through wikiRepoSnapshotSkipSha, and only that helper reads the held sha for it', () => {
  const senders: string[] = [];
  for (const file of sources(SRC)) {
    const text = readFileSync(file, 'utf8');
    if (!/\bskipSha\b/u.test(text)) continue;
    const name = path.relative(SRC, file);
    if (name === path.join('wiki-worker', 'wiki-repo-ops.ts')) continue;
    // The skip is the helper's answer, passed on as it is: `{ skipSha }`, never `skipSha: <something read here>`.
    assert.doesNotMatch(text, /\bskipSha\s*:/u, `${name} writes a skipSha of its own instead of wikiRepoSnapshotSkipSha's`);
    assert.match(text, /const skipSha = (?:skip \? )?await wikiRepoSnapshotSkipSha\(/u, `${name} names a skipSha the helper did not decide`);
    senders.push(name);
  }
  assert.deepEqual(senders.sort(), [
    'wiki-worker/wiki-docs-build-job.ts',
    'wiki-worker/wiki-docs-follow-job.ts',
    'wiki-worker/wiki-import-job.ts',
    'wiki-worker/wiki-maintain-job.ts',
    'wiki-worker/wiki-plan-draft-job.ts',
  ], 'the five jobs that ask for a snapshot by skipSha');
});
