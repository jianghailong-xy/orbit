// The `run` helper of scripts/local-ci.sh, driven with fake jobs. The landing gate kills a step whose stdout is silent for
// 30 minutes, and local-ci.sh sends a job's output to its log; so while a job runs, `run` prints a progress line to stdout
// from that run's own output, at most one per LOCAL_CI_PROGRESS_SECONDS and only when the job wrote something new. A job
// that hangs still goes silent, and so does a job whose shared $logs/<job>.log another run is writing.
//
//   npm run test:local-ci
//
// Each case defines the helper as the script has it (the text from `run() {` to the closing `}`) in a bash of its own with
// the globals the script gives it, runs one fake job, prints the exit status the script would end with, and exits with it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

const repo = path.resolve(import.meta.dirname, '..');
const script = readFileSync(path.join(repo, 'scripts/local-ci.sh'), 'utf8');
const helper = script.match(/^run\(\) \{[\s\S]*?^\}$/m)?.[0];
const scratch = mkdtempSync(path.join(tmpdir(), 'local-ci-run-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

// Runs `run <args>` in a fresh bash; returns stdout, the exit status, the seconds it took and the job's log. Stdout goes to
// $OUT, and `await_progress <n>` waits until it holds n progress lines: a fake job that ends only then does not depend on
// how late a loaded host runs the helper's one-second tick. The wait is bounded, so a missing line still fails the case.
function drive(name, args, { before = '' } = {}) {
  assert.ok(helper, 'scripts/local-ci.sh defines run() { ... }');
  const logs = path.join(scratch, name);
  const harness = `set -uo pipefail
logs=$1
await_progress() {
  for _ in $(seq 300); do [ "$(grep -cE '^ {4}[^ ]+ [0-9]+s: ' "$OUT")" -ge "$1" ] && return; sleep 0.1; done
}
export -f await_progress
declare -A status duration
failed=0
${helper}
${before}
${args}
exit "$failed"
`;
  mkdirSync(logs, { recursive: true });
  const outFile = path.join(logs, 'stdout');
  const out = openSync(outFile, 'a');
  const began = Date.now();
  const r = spawnSync('bash', ['-c', harness, 'harness', logs], {
    encoding: 'utf8', env: { ...process.env, LOCAL_CI_PROGRESS_SECONDS: '1', OUT: outFile },
    stdio: ['ignore', out, 'pipe'], timeout: 60_000,
  });
  closeSync(out);
  let log = '';
  try { log = readFileSync(path.join(logs, `${name}.log`), 'utf8'); } catch { /* no log */ }
  return { stdout: readFileSync(outFile, 'utf8'), stderr: r.stderr, status: r.status, seconds: (Date.now() - began) / 1000, log, logs };
}

const progress = (stdout, job) => stdout.split('\n').filter((l) => l.startsWith(`    ${job} `) && /^ {4}\S+ \d+s: /.test(l));

test('(a) a slow job that keeps writing prints progress lines before it ends', () => {
  const r = drive('slow', `run slow bash -c 'for i in 1 2 3 4 5; do echo "step $i"; await_progress $((i < 3 ? i : 2)); done'`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const lines = progress(r.stdout, 'slow');
  assert.ok(lines.length >= 2, `progress lines while the job ran:\n${r.stdout}`);
  assert.ok(lines.some((l) => /: step [1-4]$/.test(l)), `a progress line shows a line written before the end:\n${r.stdout}`);
  const out = r.stdout.split('\n');
  assert.ok(out.indexOf(lines[0]) < out.findIndex((l) => /^ {4}ok \(\d+s\)$/.test(l)), 'progress comes before the ok line');
  assert.equal(r.log, 'step 1\nstep 2\nstep 3\nstep 4\nstep 5\n', 'the full output is in the log');
});

test('(b) a job that stops writing prints no further progress lines', () => {
  const r = drive('quiet', `run quiet bash -c 'echo "only line"; await_progress 1; sleep 4'`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(progress(r.stdout, 'quiet').map((l) => l.replace(/\d+s:/, 'Ns:')), ['    quiet Ns: only line'], r.stdout);
});

test('(b) progress lines are trimmed and carry no control codes', () => {
  const r = drive('ctl', `run ctl bash -c 'printf "  \\033[32mgreen\\033[0m\\tdone\\r 50%%\\r 99%% \\n"; await_progress 1'`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(progress(r.stdout, 'ctl').map((l) => l.replace(/\d+s:/, 'Ns:')), ['    ctl Ns: 99%'], JSON.stringify(r.stdout));
});

test('(c) another process appending to the shared log prints no progress', () => {
  // Starts after the helper opened (and truncated) the log, then appends to it for the whole run.
  const r = drive('shared', `run shared bash -c 'sleep 5'`, {
    before: `( sleep 0.5; for i in $(seq 40); do echo "another run $i" >>"$logs/shared.log"; sleep 0.1; done ) &`,
  });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.deepEqual(progress(r.stdout, 'shared'), [], r.stdout);
  assert.match(r.log, /another run/, 'the other process did write the shared log');
});

test('(d) a failing job gives status 1, the FAILED line and its log tail; a passing one 0', () => {
  const bad = drive('bad', `run bad bash -c 'for i in $(seq 60); do echo "line $i"; done; exit 3'`);
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /^ {4}FAILED \(\d+s\) — log: .*\/bad\.log$/m);
  assert.match(bad.stdout, /^ {4}\| line 21$/m);
  assert.match(bad.stdout, /^ {4}\| line 60$/m);
  assert.doesNotMatch(bad.stdout, /^ {4}\| line 20$/m, 'the tail is 40 lines');
  assert.equal(bad.log, Array.from({ length: 60 }, (_, i) => `line ${i + 1}\n`).join(''));

  const good = drive('good', `run good true`);
  assert.equal(good.status, 0);
  assert.match(good.stdout, /^==> good: true\n {4}ok \(\d+s\)\n$/);
});

test('(e) the helper returns promptly when the job leaves a process behind', () => {
  const pidFile = path.join(scratch, 'leftover.pid');
  try {
    const r = drive('leftover', `run leftover bash -c 'sleep 30 & echo $! >${pidFile}; echo started'`);
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.seconds < 20, `returned after ${r.seconds}s`); // well before the 30 s process ends
    assert.equal(r.log, 'started\n');
  } finally {
    try { process.kill(Number(readFileSync(pidFile, 'utf8')), 'SIGKILL'); } catch { /* gone */ }
  }
});

test('a job that prints its own progress through fd 3 (go-runner) prints each line once', () => {
  const r = drive('own', `run --own-progress own bash -c 'for t in TestA TestB TestC; do sleep 1.2; echo "--- $t"; echo "--- $t" >&3; done' 3>&1`);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  for (const t of ['TestA', 'TestB', 'TestC']) {
    assert.equal(r.stdout.split('\n').filter((l) => l === `--- ${t}`).length, 1, `${t} once:\n${r.stdout}`);
  }
  assert.equal(r.log, '--- TestA\n--- TestB\n--- TestC\n');
});

// The go-runner job of the script itself, with a `go` of the test's own: it notes each `go test`'s arguments and exits with
// the status named for the half it is (`run` or `skip`).
function goRunner(name, { runExits = 0, skipExits = 0, env = {}, job = 'go-runner' } = {}) {
  const dir = path.join(scratch, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'go'), `#!/usr/bin/env bash
case "$1" in
  env) echo "${dir}" ;;
  run) cat ;;
  test) printf '%s\\n' "$(printf '%s\\t' "$@")" >>"${dir}/calls"; echo "$TMPDIR" >>"${dir}/tmpdirs"
    case " $* " in *" -run "*) echo "ran the first half"; exit ${runExits} ;; *) echo "ran the rest"; exit ${skipExits} ;; esac ;;
esac
`);
  chmodSync(path.join(dir, 'go'), 0o755);
  const { GO_TEST_SKIP: _s, GO_TEST_TIMEOUT: _t, ...inherited } = process.env;
  const r = spawnSync('bash', [path.join(repo, 'scripts/local-ci.sh'), job], {
    cwd: repo, encoding: 'utf8', timeout: 60_000,
    env: { ...inherited, ...env, PATH: `${dir}:${process.env.PATH}`, LOCAL_CI_LOGS: path.join(dir, 'logs') },
  });
  const calls = readFileSync(path.join(dir, 'calls'), 'utf8').trim().split('\n').map((l) => l.trim().split('\t'));
  const flag = (args, f) => (args.includes(f) ? args[args.indexOf(f) + 1] : undefined);
  const first = calls.find((c) => c.includes('-run'));
  const rest = calls.find((c) => !c.includes('-run'));
  return { ...r, calls, first, rest, flag };
}

test('(f) go-runner runs the suite as two halves that leave no test out', () => {
  const r = goRunner('halves');
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.calls.length, 2);
  assert.ok(r.flag(r.first, '-run'), 'one half runs a pattern');
  assert.equal(r.flag(r.first, '-skip'), undefined, 'and skips nothing of it');
  assert.equal(r.flag(r.rest, '-skip'), r.flag(r.first, '-run'), 'the other runs everything that pattern does not match');
  for (const c of r.calls) assert.equal(c.at(-1), './...', 'each over every package');
  assert.match(r.stdout, /^ran the first half$/m);
  assert.match(r.stdout, /^ran the rest$/m);
});

test('(f) GO_TEST_SKIP reaches both halves', () => {
  const r = goRunner('skipping', { env: { GO_TEST_SKIP: 'TestSlow' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(r.flag(r.first, '-skip'), 'TestSlow');
  assert.equal(r.flag(r.rest, '-skip'), `${r.flag(r.first, '-run')}|TestSlow`);
});

test('(f) GO_TEST_TMPDIR is the tests\' TMPDIR, and the caller\'s own TMPDIR is not', () => {
  const tmpdirs = (name) => readFileSync(path.join(scratch, name, 'tmpdirs'), 'utf8').split('\n').slice(0, 2);
  assert.equal(goRunner('tmpdir', { env: { GO_TEST_TMPDIR: '/run/x', TMPDIR: scratch } }).status, 0);
  assert.deepEqual(tmpdirs('tmpdir'), ['/run/x', '/run/x']);
  assert.equal(goRunner('no-tmpdir', { env: { TMPDIR: scratch } }).status, 0);
  assert.deepEqual(tmpdirs('no-tmpdir'), ['', '']);
});

test('(f) go-runner-sandbox leaves out the tests that need a real kernel, from both halves', () => {
  const r = goRunner('sandbox', { job: 'go-runner-sandbox', env: { GO_TEST_SKIP: 'TestSlow' } });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const kernel = r.flag(r.first, '-skip');
  assert.match(kernel, /^\^\((Test\w+\|){9}Test\w+\)\$\|TestSlow$/);
  assert.equal(r.flag(r.rest, '-skip'), `${r.flag(r.first, '-run')}|${kernel}`);
  assert.match(r.stdout, /leaves 10 tests to go-runner-kernel: TestManagedToolKernelOOMNotice /);
});

test('(f) go-runner-kernel fails when a test it names did not pass', { skip: process.getuid() !== 0 || !existsSync('/dev/fuse') }, () => {
  const r = goRunner('kernel', { job: 'go-runner-kernel' });
  assert.equal(r.calls.length, 1);
  assert.match(r.flag(r.first, '-run'), /^\^\((Test\w+\|){9}Test\w+\)\$$/);
  assert.equal(r.status, 1, 'the stand-in go passed nothing');
  assert.match(r.log ?? r.stdout, /TestMountSweep did not pass here/);
});

for (const [half, exits] of [['first', { runExits: 1 }], ['second', { skipExits: 1 }]]) {
  test(`(f) a failure in the ${half} half fails the job`, () => {
    const r = goRunner(`fails-${half}`, exits);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^ {2}go-runner +FAILED/m);
  });
}
