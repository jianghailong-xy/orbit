// scripts/apiserver-test-compile.sh, driven with a stub compiler: one apiserver test compile at a time on a host.
//
//   npm run test:local-ci
//
// Each case has a lock file of its own (TEST_COMPILE_LOCK), so it neither waits for nor holds up a real compile on this
// machine. The stub writes `start <name>` and `end <name>` to one shared record, which shows what overlapped. Where flock
// does not exist (macOS) the script compiles without a lock, so only the cases that need no lock run there.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const script = path.join(repo, 'scripts/apiserver-test-compile.sh');
const scratch = mkdtempSync(path.join(tmpdir(), 'apiserver-test-compile-'));
after(() => rmSync(scratch, { recursive: true, force: true }));
const has = (tool) => spawnSync('bash', ['-c', `command -v ${tool}`]).status === 0;
const needsFlock = { skip: has('flock') ? false : 'no flock on this machine' };

// Takes the script's flags, then <name> <seconds> <exit status>. One process with no children, as tsc is: a child would
// outlive a killed stub and hold its output open.
const stub = path.join(scratch, 'tsc');
writeFileSync(stub, `#!/usr/bin/env node
const { appendFileSync } = require('node:fs');
const [name, seconds, status] = process.argv.slice(-3);
const record = process.env.RECORD;
appendFileSync(record + '.args', process.argv.slice(2).join(' ') + '\\n');
appendFileSync(record + '.pids', 'pid ' + name + ' ' + process.pid + '\\n');
appendFileSync(record, 'start ' + name + '\\n');
setTimeout(() => { appendFileSync(record, 'end ' + name + '\\n'); process.exit(Number(status)); }, seconds * 1000);
`, { mode: 0o755 });

const record = (id) => path.join(scratch, `${id}.record`);
const read = (file) => (existsSync(file) ? readFileSync(file, 'utf8') : '');

// Starts one compile of the case `id`; resolves with its output and how it ended.
function compile(id, args, env = {}) {
  const child = spawn('bash', [script, stub, ...args.map(String)], {
    env: { ...process.env, RECORD: record(id), TEST_COMPILE_LOCK: path.join(scratch, `${id}.lock`), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  const done = new Promise((resolve) => child.on('close', (status, signal) => resolve({ status, signal, out })));
  return { child, done, output: () => out };
}

async function until(what, ready) {
  const deadline = Date.now() + 20_000;
  while (!ready()) {
    assert.ok(Date.now() < deadline, `timed out waiting until ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}
const waiting = (out) => out.split('\n').filter((l) => l.startsWith('==> waiting for another apiserver test compile'));

test('concurrent compiles never overlap, and all of them run', needsFlock, async () => {
  const runs = await Promise.all(['a', 'b', 'c'].map((n) => compile('serial', [n, 1, 0]).done));
  for (const r of runs) assert.equal(r.status, 0, r.out);
  const lines = read(record('serial')).trim().split('\n');
  assert.equal(lines.length, 6, lines.join('\n'));
  for (let i = 0; i < 6; i += 2) {
    assert.deepEqual([lines[i], lines[i + 1]], [`start ${lines[i].slice(6)}`, `end ${lines[i].slice(6)}`], lines.join('\n'));
  }
});

test('a flock that refuses a zero timeout, as macOS\'s Homebrew flock does, still serializes', needsFlock, async () => {
  const shim = path.join(scratch, 'zero-timeout-refused');
  mkdirSync(shim);
  const real = spawnSync('bash', ['-c', 'command -v flock'], { encoding: 'utf8' }).stdout.trim();
  writeFileSync(path.join(shim, 'flock'), `#!/usr/bin/env bash
prev=
for a in "$@"; do
  if [ "$prev" = -w ] && [ "$a" = 0 ]; then echo "flock: timeout must be greater than 0, was 0.000000" >&2; exit 64; fi
  prev=$a
done
exec ${real} "$@"
`, { mode: 0o755 });
  const env = { PATH: `${shim}:${process.env.PATH}`, TEST_COMPILE_PROGRESS_SECONDS: '1' };
  const runs = await Promise.all(['a', 'b'].map((n) => compile('zero', [n, 1, 0], env).done));
  for (const r of runs) assert.equal(r.status, 0, r.out);
  assert.match(read(record('zero')), /^start (\w)\nend \1\nstart (\w)\nend \2\n$/);
});

test('a killed holder frees the lock, and its compiler dies with it',
  { skip: needsFlock.skip || (has('setpriv') ? false : 'no setpriv on this machine') }, async () => {
    const holder = compile('killed', ['holder', 300, 0]);
    await until('the holder compiles', () => read(record('killed')).includes('start holder'));
    const next = compile('killed', ['next', 0, 0]);
    await until('the next one waits', () => waiting(next.output()).length > 0);
    assert.doesNotMatch(read(record('killed')), /start next/);
    holder.child.kill('SIGKILL'); // the script alone, not its process group
    const r = await next.done;
    assert.equal(r.status, 0, r.out);
    assert.match(read(record('killed')), /start next\nend next\n$/);
    const pid = Number(read(`${record('killed')}.pids`).match(/^pid holder (\d+)$/m)[1]);
    await until('the killed holder\'s compiler is gone', () => {
      try { process.kill(pid, 0); return false; } catch { return true; }
    });
  });

test('a waiting run says so at once, then once per interval, and compiles when the lock is free', needsFlock, async () => {
  // The holder keeps the lock until three lines are out, so a slow start of the waiting run does not matter.
  const holder = compile('progress', ['holder', 300, 0]);
  await until('the holder compiles', () => read(record('progress')).includes('start holder'));
  const next = compile('progress', ['next', 0, 0], { TEST_COMPILE_PROGRESS_SECONDS: '1' });
  await until('the waiting run printed three lines', () => waiting(next.output()).length >= 3);
  process.kill(Number(read(`${record('progress')}.pids`).match(/^pid holder (\d+)$/m)[1]), 'SIGKILL');
  const r = await next.done;
  assert.equal(r.status, 0, r.out);
  await holder.done;
  const lines = waiting(r.out);
  assert.match(lines[0], /\(0s of at most 3600s\)$/, 'the first line comes when the wait starts, with the default bound');
  const at = lines.map((l) => Number(l.match(/\((\d+)s of at most/)[1]));
  assert.ok(at.every((s, i) => i === 0 || s > at[i - 1]), `at most one line per 1 s interval:\n${r.out}`);
  assert.match(readFileSync(script, 'utf8'), /\$\{TEST_COMPILE_PROGRESS_SECONDS:-60\}/, 'the interval is a minute by default');
});

test('the wait is bounded: past the limit it fails with the reason and does not compile', needsFlock, async () => {
  const holder = compile('bounded', ['holder', 300, 0]);
  await until('the holder compiles', () => read(record('bounded')).includes('start holder'));
  const r = await compile('bounded', ['next', 0, 0], { TEST_COMPILE_WAIT_SECONDS: '2' }).done;
  assert.equal(r.status, 2, r.out);
  assert.match(r.out, /gave up after \d+s: another apiserver test compile still holds .*bounded\.lock/);
  assert.doesNotMatch(read(record('bounded')), /start next/);
  holder.child.kill('SIGKILL');
  await holder.done;
});

test('the compile\'s exit status is passed on, and its flags come after --singleThreaded', async () => {
  const r = await compile('status', ['-p', 'tsconfig.test.json', 'bad', 0, 3]).done;
  assert.equal(r.status, 3, r.out);
  assert.equal(read(`${record('status')}.args`), '--singleThreaded -p tsconfig.test.json bad 0 3\n');
  assert.equal((await compile('status', ['good', 0, 0]).done).status, 0, 'a failed compile leaves the lock free');
});

test('npm test and run-pg-spec.sh compile the test tree only through the script', () => {
  const unit = JSON.parse(readFileSync(path.join(repo, 'src/apiserver/package.json'), 'utf8')).scripts.test;
  assert.match(unit, /^bash \.\.\/\.\.\/scripts\/apiserver-test-compile\.sh tsc -p tsconfig\.test\.json && /);
  const pg = readFileSync(path.join(repo, 'scripts/run-pg-spec.sh'), 'utf8').split('\n').filter((l) => /"\$TSC" /.test(l) && / -p /.test(l));
  assert.equal(pg.length, 2, pg.join('\n'));
  for (const l of pg) assert.match(l, /bash "\$REPO\/scripts\/apiserver-test-compile\.sh" "\$TSC" -p .*\$\{RUN_PG_SPEC_TSC_FLAGS:-\}/);
});
