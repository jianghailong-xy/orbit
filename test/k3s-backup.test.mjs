// What deploy/k3s-backup/k3s-ceph-backup may call a good backup, and when it must not run at all. The script itself on generated data;
// only age and curl are stand-ins, a cipher that is none and a directory for the bucket, because CI has neither age nor Ceph.
//
//   npm run test:k3s-backup
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const kit = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'deploy/k3s-backup');
const publicKey = (letter) => `age1${letter.repeat(58)}`;
const [CHECK, RECOVERY, OTHER] = ['q', 'p', 'z'].map(publicKey);

// `age -R FILE -o OUT` writes one header line for each key and then the plain bytes; `age -d -i KEY IN` drops the header.
const AGE = `#!/bin/bash
if [ "$1" = -d ]; then sed '1,/^---$/d' "$4"; exit; fi
{ grep -v '^#' "$2" | sed 's/.*/-> X25519 key/'; echo ---; cat; } > "$4"
`;
// The bucket is $BUCKET_DIR; a PUT is -T. DOWN refuses the connection, DAMAGE changes what is read back.
const CURL = `#!/bin/bash
out= put= last=; for a in "$@"; do case $last in -o) out=$a ;; -T) put=$a ;; esac; last=$a; done
[ -z "\${DOWN:-}" ] || { echo 'curl: (7) refused' >&2; exit 7; }
name=$BUCKET_DIR/$(basename "$last")
if [ -n "$put" ]; then echo "$last" >> "$BUCKET_DIR.puts"; cp "$put" "$name"; exit; fi
[ -e "$name" ] || exit 22
cp "$name" "$out"; [ -z "\${DAMAGE:-}" ] || echo damaged >> "$out"
`;

let dir;
const at = (...parts) => path.join(dir, ...parts);
const put = (file, text, mode) => { mkdirSync(path.dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); if (mode) chmodSync(at(file), mode); };
const spool = () => readdirSync(at('spool')).filter((name) => name.endsWith('.age'));
const uploads = () => (existsSync(at('bucket.puts')) ? readFileSync(at('bucket.puts'), 'utf8').trim().split('\n').length : 0);
const metric = (name) => Number(readFileSync(at('metrics/k3s-backup.prom'), 'utf8').match(new RegExp(`^orbit_k3s_backup_${name} (\\d+)$`, 'm'))[1]);
const run = (args = [], env = {}) => spawnSync('bash', [path.join(kit, 'k3s-ceph-backup'), ...args], {
  encoding: 'utf8',
  env: { PATH: `${at('bin')}:${process.env.PATH}`, K3SBK_CONF: at('conf'), K3SBK_ROOT: at('root'), K3SBK_TMP: at('tmp'), BUCKET_DIR: at('bucket'), ...env },
});

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'k3s-backup-'));
  for (const name of ['spool', 'metrics', 'bucket', 'tmp']) mkdirSync(at(name));
  put('bin/age', AGE, 0o755);
  put('bin/age-keygen', `#!/bin/bash\necho ${CHECK}\n`, 0o755);
  put('bin/curl', CURL, 0o755);
  put('conf/env', readFileSync(path.join(kit, 'env'), 'utf8').replace(/^SPOOL=.*$/m, `SPOOL=${at('spool')}`).replace(/^PROM=.*$/m, `PROM=${at('metrics/k3s-backup.prom')}`));
  cpSync(path.join(kit, 'files'), at('conf/files'));
  put('conf/recipients', `# check key, recovery key\n${CHECK}\n${RECOVERY}\n`);
  for (const file of readFileSync(at('conf/files'), 'utf8').split('\n').filter((line) => line && !line.startsWith('#'))) put(path.join('root', file, ...(/(tls|cred|etc|k3s|\.d)$/.test(file) && !file.endsWith('.service') ? ['one'] : [])), file);
  put('root/etc/rancher/k3s/config.yaml', 'node-name: hpc\n');
  put('root/etc/rancher/k3s/server-staged/old', 'left out');
  mkdirSync(at('root/var/lib/rancher/k3s/server/db'));
  const made = spawnSync('python3', ['-c', 'import sqlite3, sys; d = sqlite3.connect(sys.argv[1]); d.execute("CREATE TABLE kine (id INTEGER PRIMARY KEY, name TEXT)"); d.executemany("INSERT INTO kine (name) VALUES (?)", [("a",)] * 42); d.commit()', at('root/var/lib/rancher/k3s/server/db/state.db')]);
  assert.equal(made.status, 0, String(made.stderr));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

test('it refuses to run without exactly two keys, one of them its own check key', () => {
  for (const [what, lines] of [
    ['none', []], ['its own only', [CHECK]], ["the owner's only", [RECOVERY]], ['the same twice', [CHECK, CHECK]],
    ['three', [CHECK, RECOVERY, OTHER]], ['two, neither its own', [RECOVERY, OTHER]], ['a line that is no key', [CHECK, 'ssh-ed25519 AAAA']],
  ]) {
    put('conf/recipients', `# keys\n${lines.join('\n')}\n`);
    const result = run();
    assert.equal(result.status, 1, what);
    assert.match(result.stderr, /^refusing: /, what);
    assert.deepEqual(spool(), [], what);
    assert.equal(uploads(), 0, what);
    assert.equal(metric('last_attempt_success'), 0, what);
  }
});

test('a backup counts once it was read back and opened, and leaves nothing plain behind', () => {
  const result = run();
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^ok \d{8}T\d{6}Z\.tar\.gz\.age revision 42$/m);
  assert.equal(metric('last_attempt_success'), 1);
  assert.equal(metric('datastore_revision'), 42);
  assert.equal(metric('waiting_for_upload'), 0);
  assert.ok(Math.abs(metric('last_verified_timestamp_seconds') - Date.now() / 1000) < 60);
  assert.deepEqual(readdirSync(at('tmp')), []);
});

test('the folders above the files keep their modes, so putting them back cannot close /etc', () => {
  chmodSync(at('root/etc'), 0o755);
  chmodSync(at('root/var/lib/rancher'), 0o711);
  assert.equal(run().status, 0);
  mkdirSync(at('out'));
  assert.equal(spawnSync('bash', ['-c', '"$0" -d -i key "$1" | tar -xzpf - -C "$2"', at('bin/age'), at('spool', spool()[0]), at('out')]).status, 0);
  const mode = (file) => (statSync(at('out/files', file)).mode & 0o777).toString(8);
  assert.deepEqual([mode('etc'), mode('var/lib/rancher')], ['755', '711']);
});

test('a copy that comes back damaged is a failure, and the retry stores no second one', () => {
  const failed = run([], { DAMAGE: '1' });
  assert.equal(failed.status, 1);
  assert.match(failed.stderr, /FAILED at: check /);
  assert.deepEqual([metric('last_attempt_success'), metric('last_verified_timestamp_seconds'), metric('waiting_for_upload')], [0, 0, 1]);
  assert.equal(run(['--upload']).status, 0);
  assert.deepEqual([metric('last_attempt_success'), metric('waiting_for_upload'), uploads()], [1, 0, 1]);
});

test('with Ceph away the backup waits, and the next upload sends it', () => {
  assert.notEqual(run([], { DOWN: '1' }).status, 0);
  assert.deepEqual([spool().length, metric('waiting_for_upload'), metric('last_attempt_success')], [1, 1, 0]);
  assert.equal(run(['--upload']).status, 0);
  assert.deepEqual([metric('waiting_for_upload'), metric('last_attempt_success')], [0, 1]);
});

test('a missing file stops the backup, and only the newest three stay in the spool', () => {
  for (const day of [1, 2, 3]) for (const end of ['', '.done']) put(`spool/2026010${day}T000000Z.tar.gz.age${end}`, 'old');
  assert.equal(run().status, 0);
  assert.equal(spool().length, 3);
  assert.ok(!existsSync(at('spool/20260101T000000Z.tar.gz.age')) && !existsSync(at('spool/20260101T000000Z.tar.gz.age.done')));
  rmSync(at('root/etc/wireguard/wg1.key'));
  const result = run();
  assert.equal(result.status, 1);
  assert.match(result.stderr, /missing: \/etc\/wireguard\/wg1\.key/);
});
