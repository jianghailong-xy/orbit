// scripts/run-pg-spec.sh stopped by a signal while a spec runs: it names the spec it cut off, prints no OK, removes its
// container and exits non-zero. A run nobody stops reports as ever.
//
//   npm run test:local-ci
//
// The script runs in a copy of the tree with a stub docker, compiler and Prisma, so no case needs a database. The specs
// are real `node --test` children.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const scratch = mkdtempSync(path.join(tmpdir(), 'run-pg-spec-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

const put = (file, text, mode = 0o644) => {
  mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true });
  writeFileSync(path.join(scratch, file), text);
  chmodSync(path.join(scratch, file), mode);
};
mkdirSync(path.join(scratch, 'scripts'));
for (const f of ['run-pg-spec.sh', 'pg-matrix-summary.lib.sh']) copyFileSync(path.join(repo, 'scripts', f), path.join(scratch, 'scripts', f));
put('scripts/worktree-overlay.sh', 'exit 0\n');
// "Compiles" the specs, which are plain JavaScript here.
put('scripts/apiserver-test-compile.sh', 'mkdir -p build && for f in src/*.ts; do b="${f##*/}"; cp "$f" "build/${b%.ts}.js"; done\n');
for (const tool of ['tsc', 'prisma']) put(`src/apiserver/node_modules/.bin/${tool}`, '#!/bin/sh\nexit 0\n', 0o755);
// Containers are lines of a file.
put('bin/docker', `#!/bin/bash
case "$1" in
  run) while [ "$1" != --name ]; do shift; done; echo "$2" >>"$CONTAINERS" ;;
  exec) echo 1 ;;
  rm) for name; do :; done; { grep -vx "$name" "$CONTAINERS" || true; } >"$CONTAINERS.new"; mv "$CONTAINERS.new" "$CONTAINERS" ;;
esac
`, 0o755);
put('src/apiserver/src/slow.pg.spec.ts', `const fs = require('node:fs');
require('node:test')('slow', async () => {
  fs.writeFileSync(process.env.STARTED, String(process.pid));
  await new Promise((r) => setTimeout(r, Number(process.env.SLOW_MS)));
});
`);
put('src/apiserver/src/pass.pg.spec.ts', "require('node:test')('passes', () => {});\n");
put('src/apiserver/src/fail.pg.spec.ts', "require('node:test')('fails', () => { throw new Error('no'); });\n");

function run(id, specs, slowMs = 4000) {
  const containers = path.join(scratch, `${id}.containers`);
  const started = path.join(scratch, `${id}.started`);
  writeFileSync(containers, '');
  const env = { ...process.env, PATH: `${path.join(scratch, 'bin')}:${process.env.PATH}`, CONTAINERS: containers, STARTED: started, SLOW_MS: String(slowMs), NODE: process.execPath };
  // This file is itself a node --test child, which a nested node --test takes as its own.
  for (const k of Object.keys(env)) if (k.startsWith('NODE_TEST') || k.startsWith('RUN_PG_SPEC')) delete env[k];
  const child = spawn('bash', ['scripts/run-pg-spec.sh', ...specs.map((s) => `src/apiserver/src/${s}.pg.spec.ts`)],
    { cwd: scratch, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', (status) => resolve({ status, out, left: readFileSync(containers, 'utf8') })));
  return { child, done, started, containers };
}

async function until(what, ready, limitMs = 60_000) {
  const deadline = Date.now() + limitMs;
  while (!ready()) {
    assert.ok(Date.now() < deadline, `timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

for (const [name, signal, status, group] of [
  ['SIGTERM to the script', 'SIGTERM', 143, false],
  ['SIGTERM to its process group', 'SIGTERM', 143, true],
  ['SIGINT to its process group, as Ctrl-C sends', 'SIGINT', 130, true],
]) {
  test(`${name} while a spec runs: the spec is named, there is no OK, and nothing is left`, async () => {
    const r = run(name.replaceAll(/\W/g, '-'), ['pass', 'slow'], 60_000);
    await until('the slow spec runs', () => existsSync(r.started) && readFileSync(r.started, 'utf8') !== '');
    const spec = Number(readFileSync(r.started, 'utf8'));
    assert.notEqual(readFileSync(r.containers, 'utf8'), '', 'the run has a container');
    process.kill(group ? -r.child.pid : r.child.pid, signal);
    // The script waits for `timeout`, its own job, so the spec below it can go a moment later. Left alone it lives far
    // longer than this wait.
    try { await until('the spec is stopped', () => !alive(spec), 15_000); } finally { if (alive(spec)) process.kill(spec, 'SIGKILL'); }
    const { status: got, out, left } = await r.done;
    assert.equal(got, status, out);
    assert.match(out, new RegExp(`^RED: slow\\.pg\\.spec\\.ts: CUT OFF by ${signal} `, 'm'));
    assert.match(out, /^==== pass\.pg\.spec\.ts tests=1 pass=1 fail=0 skipped=0 $/m);
    assert.doesNotMatch(out, /==> OK/);
    assert.equal(left, '', 'its container is removed');
  });
}

test('a run nobody stops: a pass is OK, and a failure is confirmed once and RED', async () => {
  const [pass, fail] = [await run('pass', ['pass', 'slow']).done, await run('fail', ['pass', 'fail']).done];
  assert.equal(pass.status, 0, pass.out);
  assert.match(pass.out, /^==> OK: 2 spec\(s\) witnessed against PostgreSQL 1, no skips$/m);
  assert.equal(fail.status, 1, fail.out);
  assert.match(fail.out, /^RED: fail\.pg\.spec\.ts: .*REPRODUCED on a second run/m);
  assert.doesNotMatch(fail.out + pass.out, /CUT OFF/);
  assert.equal(pass.left + fail.left, '', 'their containers are removed');
});
