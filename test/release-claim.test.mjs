import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, existsSync, readFileSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve('.claude/skills/upgrade/release-claim.sh');
const commit = '366d40d465aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const other = 'a3dc04252dbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const fixture = () => {
  const tmp = mkdtempSync(path.join(tmpdir(), 'claim-'));
  const run = (args, env = {}) => {
    const r = spawnSync('bash', [script, ...args], { encoding: 'utf8', env: { ...process.env, TMPDIR: tmp, ...env } });
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
  };
  return { tmp, run };
};

test('a second session claiming the same commit is refused, naming the holder, commit and phase', () => {
  const { tmp, run } = fixture();
  assert.equal(run(['claim', commit, 'sessA'], { ORBIT_SESSION_ID: 'runA' }).status, 0);
  assert.equal(run(['phase', commit, 'build']).status, 0);
  const second = run(['claim', commit, 'sessB'], { ORBIT_SESSION_ID: 'runB' });
  assert.equal(second.status, 3, second.output);
  assert.match(second.output, /session sessA \(run runA\) is already deploying 366d40d465a/);
  assert.match(second.output, /phase build/);
  assert.match(second.output, /no worktree, no unit/);
  // The refusal changed nothing: the holder is still sessA.
  assert.match(readFileSync(path.join(tmp, 'orbit-release-claims', '366d40d46', 'owner'), 'utf8'), /session=sessA/);
});

test('a different commit is not stopped by the claim (the upgrade lock still refuses it)', () => {
  const { run } = fixture();
  assert.equal(run(['claim', commit, 'sessA']).status, 0);
  assert.equal(run(['claim', other, 'sessB']).status, 0);
});

test('the same session claims again, a released claim is free, and a stale claim is taken over', () => {
  const { tmp, run } = fixture();
  assert.equal(run(['claim', commit, 'sessA']).status, 0);
  assert.equal(run(['claim', commit, 'sessA']).status, 0);
  assert.equal(run(['claim', commit, 'sessB']).status, 3);
  assert.equal(run(['claim', commit, 'sessB'], { ORBIT_CLAIM_TTL: '0' }).status, 0);
  assert.equal(run(['release', commit]).status, 0);
  assert.equal(existsSync(path.join(tmp, 'orbit-release-claims', '366d40d46')), false);
  assert.equal(run(['claim', commit, 'sessC']).status, 0);
});

test('show names the holder, or says nothing is in flight', () => {
  const { run } = fixture();
  assert.equal(run(['show', commit]).status, 1);
  run(['claim', commit, 'sessA']);
  const shown = run(['show', commit]);
  assert.equal(shown.status, 0);
  assert.match(shown.output, /session sessA/);
});
