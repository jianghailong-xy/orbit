import assert from 'node:assert/strict';
import { test } from 'node:test';
import { movesWorkDir, repoUrlNeedsGit, type RepoUrlCurrent } from './repo-url-needs-git';

const URL = 'https://github.com/o/docs';
const folder: RepoUrlCurrent = { name: 'parent', source: 'MACHINE', workDir: '/work/parent', workDirIsGit: false, repoUrl: null };

test('refuses a Repository URL on a folder known not to be git', () => {
  const err = repoUrlNeedsGit(folder, { repoUrl: URL });
  assert.equal((err?.getResponse() as { code: string }).code, 'REPO_URL_NEEDS_GIT');
  assert.match(err!.message, /parent.*\/work\/parent.*not a git repository/);
  assert.ok(repoUrlNeedsGit(folder, { repoUrl: URL, workDir: '/work/parent' }), 'the same directory again is no move');
  assert.ok(repoUrlNeedsGit({ ...folder, repoUrl: URL }, { repoUrl: 'https://github.com/o/other' }));
});
test('allows git, never probed, a move, and a GitHub clone', () => {
  assert.equal(repoUrlNeedsGit({ ...folder, workDirIsGit: true }, { repoUrl: URL }), null);
  assert.equal(repoUrlNeedsGit({ ...folder, workDirIsGit: null }, { repoUrl: URL }), null);
  assert.equal(repoUrlNeedsGit(folder, { repoUrl: URL, workDir: '/work/parent/docs' }), null);
  assert.equal(repoUrlNeedsGit({ ...folder, source: 'GITHUB' }, { repoUrl: URL }), null);
});
test('allows clearing it, resending it, and writes that do not name it', () => {
  assert.equal(repoUrlNeedsGit({ ...folder, repoUrl: URL }, { repoUrl: '' }), null);
  assert.equal(repoUrlNeedsGit({ ...folder, repoUrl: URL }, { repoUrl: URL }), null);
  assert.equal(repoUrlNeedsGit({ ...folder, repoUrl: URL }, {}), null);
});
test('a move is another directory, not the same one sent back', () => {
  assert.equal(movesWorkDir(folder, { workDir: '/work/parent/docs' }), true);
  assert.equal(movesWorkDir(folder, { workDir: '/work/parent' }), false);
  assert.equal(movesWorkDir(folder, {}), false);
});
