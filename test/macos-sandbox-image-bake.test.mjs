import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(repo, 'deploy/managed-runner/macos-sandbox-image/bake.sh');

function fixture(t, stateful) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'orbit-macos-bake-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const recipe = path.join(dir, 'recipe');
  const bin = path.join(dir, 'tools/bin');
  const home = path.join(dir, 'tart-home');
  mkdirSync(recipe, { recursive: true });
  mkdirSync(bin, { recursive: true });
  mkdirSync(path.join(dir, 'tools/cache'), { recursive: true });
  mkdirSync(path.join(dir, 'tools/plugins'), { recursive: true });
  mkdirSync(path.join(home, 'vms/orbit-m3-clean'), { recursive: true });
  writeFileSync(path.join(home, 'vms/orbit-m3-clean/state.vzvmsave'), 'clean state');
  writeFileSync(path.join(dir, 'tart.log'), '');
  copyFileSync(source, path.join(recipe, 'bake.sh'));
  writeFileSync(path.join(recipe, 'image.lock'), '');
  writeFileSync(path.join(bin, 'packer'), '', { mode: 0o755 });
  writeFileSync(path.join(bin, 'tart'), `#!/bin/bash
set -eu
case "$1" in
  clone)
    mkdir -p "$TART_HOME/vms/$3"
    if [[ -n \${ORBIT_TEST_STATEFUL:-} ]]; then : > "$TART_HOME/vms/$3/state.vzvmsave"; fi
    ;;
  run|exec) exec sleep 60 ;;
  stop|delete) printf '%s\n' "$*" >> "$ORBIT_TEST_DIR/tart.log" ;;
esac
`, { mode: 0o755 });
  writeFileSync(path.join(bin, 'df'), `#!/bin/bash
set -eu
n=0
if [[ -f $ORBIT_TEST_DIR/df-count ]]; then read -r n < "$ORBIT_TEST_DIR/df-count"; fi
printf '%s\n' "$((n + 1))" > "$ORBIT_TEST_DIR/df-count"
available=30
if (( n > 0 )); then available=0; fi
printf 'Filesystem 1G-blocks Used Available Capacity Mounted on\\n/dev/test 100 70 %s 70%% /\\n' "$available"
`, { mode: 0o755 });
  return {
    dir,
    script: path.join(recipe, 'bake.sh'),
    env: {
      ...process.env,
      ORBIT_MACOS_BAKE_DIR: dir,
      ORBIT_MACOS_BAKE_MIN_FREE_GIB: '17',
      ORBIT_TEST_DIR: dir,
      ORBIT_TEST_STATEFUL: stateful ? '1' : '',
    },
  };
}

for (const stateful of [false, true]) {
  test(`bake disk guard preserves clean states (own VM stateful: ${stateful})`, (t) => {
    const { dir, script, env } = fixture(t, stateful);
    const vm = 'macos26-dev-test';
    const result = spawnSync('bash', [script, 'check', vm], { env, encoding: 'utf8', timeout: 15000 });
    assert.equal(result.status, 1, `${result.stdout}\n${result.stderr}`);
    const calls = readFileSync(path.join(dir, 'tart.log'), 'utf8').trim().split('\n').filter(Boolean);
    const stops = calls.filter((call) => call.startsWith('stop '));
    assert.ok(calls.every((call) => !call.includes('orbit-m3-clean')), calls.join('\n'));
    if (stateful) {
      assert.deepEqual(calls, []);
    } else {
      assert.ok(stops.length > 0, 'the guard did not stop its own running VM');
      assert.ok(stops.every((call) => call === `stop ${vm}-check --timeout 5`), calls.join('\n'));
      assert.deepEqual(calls.filter((call) => call.startsWith('delete ')), [`delete ${vm}-check`]);
    }
  });
}
