import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  checkExecPaths,
  ctlCommand,
  encodeFrame,
  endMessage,
  execKindRefusal,
  ExecQueryRefused,
  FrameReader,
  KIND_MOUNT,
  LOGIN_SHELL,
  MAX_FRAME,
  message,
  parseExecQuery,
  SANDBOX_EXEC_RELEASE,
  stoppedWhy,
  macosRunRecord,
  windowsRunRecord,
  type ExecRequest,
  type SandboxKind,
} from './sandbox-exec-protocol';
import { WINDOWS_PATH_MESSAGE } from './windows-sandbox-path';

// The exec WebSocket's protocol, v=1 (docs/sandbox-design.md §8): the query, the ctl command it becomes, the
// supervisor's frames cut out of a stream, and how a command's end is told. The relay itself is sandbox-exec.pg.spec.ts.

const q = (pairs: Array<[string, string]>) => new URLSearchParams(pairs);
const refused = (pairs: Array<[string, string]>, code: string, message: RegExp) =>
  assert.throws(() => parseExecQuery(q(pairs)), (e: unknown) => e instanceof ExecQueryRefused && e.code === code && message.test(e.message));
/** The query, then its paths against the row's kind, as the relay checks them once it has read the row. */
const pathsFor = (pairs: Array<[string, string]>, kind: SandboxKind) => checkExecPaths(parseExecQuery(q(pairs)), kind);
const refusedFor = (pairs: Array<[string, string]>, kind: SandboxKind, message: RegExp) =>
  assert.throws(() => pathsFor(pairs, kind), (e: unknown) => e instanceof ExecQueryRefused && e.code === 'SANDBOX_EXEC_BAD_REQUEST' && message.test(e.message));

test('only v=1 is spoken; any other version, or none, is refused naming the release that speaks it', () => {
  const release = new RegExp(`Update this runner to ${SANDBOX_EXEC_RELEASE.replace(/\./g, '\\.')} to use sandboxes\\.$`);
  refused([['v', '2'], ['argv', 'true']], 'SANDBOX_EXEC_VERSION', release);
  refused([['v', '2']], 'SANDBOX_EXEC_VERSION', /asked for sandbox exec with protocol v=2; this Orbit server speaks v=1/);
  refused([['argv', 'true']], 'SANDBOX_EXEC_VERSION', /with no protocol version/);
  refused([['v', '1.0']], 'SANDBOX_EXEC_VERSION', release);
  assert.equal(parseExecQuery(q([['v', '1'], ['argv', 'true']])).op, 'run');
});

test('run: argv, a login shell with a terminal when there is none, sizes, cwd and term', () => {
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['argv', 'sh'], ['argv', '-c'], ['argv', 'echo a b']])), { op: 'run', argv: ['sh', '-c', 'echo a b'], tty: false });
  assert.deepEqual(parseExecQuery(q([['v', '1']])), { op: 'run', argv: null, tty: true });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['tty', '1'], ['rows', '40'], ['cols', '120'], ['cwd', '/work'], ['term', 'screen-256color']])), {
    op: 'run', argv: null, tty: true, rows: 40, cols: 120, cwd: '/work', term: 'screen-256color',
  });
  refused([['v', '1'], ['rows', '40']], 'SANDBOX_EXEC_BAD_REQUEST', /rows and cols go together/);
  refused([['v', '1'], ['rows', '0'], ['cols', '5']], 'SANDBOX_EXEC_BAD_REQUEST', /rows must be/);
  refusedFor([['v', '1'], ['cwd', 'work']], 'LINUX', /cwd must be an absolute path/);
  refused([['v', '1'], ['cwd', '']], 'SANDBOX_EXEC_BAD_REQUEST', /cwd must be an absolute path/);
  refused([['v', '1'], ['argv', 'a\0b']], 'SANDBOX_EXEC_BAD_REQUEST', /NUL/);
  refused([['v', '1'], ['term', 'x; rm -rf /']], 'SANDBOX_EXEC_BAD_REQUEST', /terminal type/);
  refused([['v', '1'], ['op', 'shell']], 'SANDBOX_EXEC_BAD_REQUEST', /Unknown op/);
});

test('attach, kill and the copies', () => {
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'attach'], ['id', '0123abcd'], ['offset', '4096']])), { op: 'attach', commandId: '0123abcd', offset: 4096 });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'attach'], ['id', '0123abcd']])), { op: 'attach', commandId: '0123abcd', offset: 0 });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'kill'], ['id', '0123abcd']])), { op: 'kill', commandId: '0123abcd' });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'tar-in'], ['path', '/work']])), { op: 'tar-in', path: '/work' });
  refused([['v', '1'], ['op', 'attach']], 'SANDBOX_EXEC_BAD_REQUEST', /needs the command's id/);
  refused([['v', '1'], ['op', 'kill'], ['id', '../x']], 'SANDBOX_EXEC_BAD_REQUEST', /needs the command's id/);
  refused([['v', '1'], ['op', 'attach'], ['id', 'a'], ['offset', '-1']], 'SANDBOX_EXEC_BAD_REQUEST', /offset/);
  refusedFor([['v', '1'], ['op', 'tar-out'], ['path', 'relative']], 'LINUX', /path must be an absolute path/);
  refused([['v', '1'], ['op', 'tar-out']], 'SANDBOX_EXEC_BAD_REQUEST', /path must be an absolute path/);
});

test('what runs in the Pod is always the supervisor\'s ctl, with --frames for run and attach', () => {
  const image = { env: ['PATH=/usr/bin:/bin', 'LANG=C.UTF-8'], workingDir: '/srv' };
  assert.deepEqual(ctlCommand({ op: 'run', argv: ['false'], tty: false }, image), [
    '/.orbit/init', 'ctl', 'run', '--frames', '--cwd', '/srv', '--env', 'PATH=/usr/bin:/bin', '--env', 'LANG=C.UTF-8', '--', 'false',
  ]);
  assert.deepEqual(ctlCommand({ op: 'run', argv: ['ls'], tty: false, cwd: '/work' }, { env: [], workingDir: null }), [
    '/.orbit/init', 'ctl', 'run', '--frames', '--cwd', '/work', '--', 'ls',
  ]);
  assert.deepEqual(ctlCommand({ op: 'run', argv: null, tty: true, rows: 30, cols: 90 }, image), [
    '/.orbit/init', 'ctl', 'run', '--frames', '--cwd', '/', '--env', 'PATH=/usr/bin:/bin', '--env', 'LANG=C.UTF-8', '--env', 'TERM=xterm-256color',
    '--tty', '--rows', '30', '--cols', '90', '--', ...LOGIN_SHELL,
  ]);
  assert.deepEqual(ctlCommand({ op: 'attach', commandId: 'abc', offset: 12 }, image), ['/.orbit/init', 'ctl', 'attach', '--frames', 'abc', '12']);
  assert.deepEqual(ctlCommand({ op: 'kill', commandId: 'abc' }, image), ['/.orbit/init', 'ctl', 'kill', 'abc']);
  assert.deepEqual(ctlCommand({ op: 'tar-out', path: '/work' }, image), ['/.orbit/init', 'ctl', 'tar-out', '/work']);
});

test('frames are cut out of the stream whatever the chunks, and a frame over the limit is refused', () => {
  const frames = [encodeFrame(1, Buffer.from('hello')), encodeFrame(3, Buffer.from('{"started":{"id":"x","offset":0}}')), encodeFrame(2, Buffer.alloc(0))];
  const stream = Buffer.concat(frames);
  for (let cut = 1; cut < stream.length; cut++) {
    const reader = new FrameReader();
    const got = [...reader.push(stream.subarray(0, cut)), ...reader.push(stream.subarray(cut))];
    assert.deepEqual(got.map((f) => [f.kind, f.payload.toString()]), [[1, 'hello'], [3, '{"started":{"id":"x","offset":0}}'], [2, '']], `cut at ${cut}`);
    assert.equal(reader.buffered, 0);
  }
  const reader = new FrameReader();
  const big = Buffer.alloc(5);
  big[0] = 1;
  big.writeUInt32BE((1 << 20) + 1, 1);
  assert.throws(() => reader.push(big), /a frame of 1048577 bytes/);
});

test("a command's end as the client is told it, and the code the CLI exits with", () => {
  assert.deepEqual(endMessage({ code: 1 }), { type: 'exit', code: 1 });
  assert.deepEqual(endMessage({ signal: 15 }), { type: 'exit', code: 143, signal: 15 });
  assert.deepEqual(endMessage({ signal: 9, killed: 'KILLED' }), { type: 'killed', reason: 'KILLED', code: 137, message: 'the command was killed' });
  assert.deepEqual(endMessage({ signal: 9, killed: 'KILLED_UNATTACHED' }), {
    type: 'killed', reason: 'KILLED_UNATTACHED', code: 255, message: 'the command was killed after 10 minutes without a client',
  });
  assert.deepEqual(endMessage({ killed: 'SANDBOX_STOPPED' }), { type: 'killed', reason: 'SANDBOX_STOPPED', code: 255, message: 'the sandbox stopped while the command ran' });
  assert.deepEqual(endMessage({ code: 0, killed: 'SANDBOX_STOPPED' }), { type: 'exit', code: 0 });
});

test('a command its sandbox stopped under is told the stop reason and the failure recorded, when they are known', () => {
  assert.equal(stoppedWhy(null, null), '');
  assert.equal(stoppedWhy('IDLE', null), ' (IDLE)');
  assert.equal(
    stoppedWhy('LOST', "The Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume."),
    " (LOST: The Windows supervisor ended: DISK_FULL: The machine's disk reached 14.0 GiB of its 15 GiB scratch volume)",
  );
  assert.equal(stoppedWhy('NETWORK_UNCONFINED', 'Its supervisor reached 10.0.0.1:6443 at a re-probe. '), ' (NETWORK_UNCONFINED: Its supervisor reached 10.0.0.1:6443 at a re-probe)');
});

// The worktree mount's ops (docs/sandbox-worktree-mount-plan.md §6.2.3, §6.6.3). The relay itself is
// sandbox-exec-relay.spec.ts and sandbox-mount.pg.spec.ts.
const MOUNT = '0123456789abcdef0123456789abcdef';

test('mount, mount-attach and unmount: the id, the mode, and the ctl each becomes', () => {
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount'], ['id', MOUNT]])), { op: 'mount', mountId: MOUNT, readOnly: false });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount'], ['id', MOUNT], ['mode', 'read-write']])), { op: 'mount', mountId: MOUNT, readOnly: false });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount'], ['id', MOUNT], ['mode', 'read-only']])), { op: 'mount', mountId: MOUNT, readOnly: true });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount-attach'], ['id', MOUNT]])), { op: 'mount-attach', mountId: MOUNT });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'unmount'], ['id', MOUNT]])), { op: 'unmount', mountId: MOUNT });
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'unmount']])), { op: 'unmount', mountId: null }, "no id: the sandbox's live mount");
  refused([['v', '1'], ['op', 'mount']], 'SANDBOX_EXEC_BAD_REQUEST', /mount needs the mount's id/);
  refused([['v', '1'], ['op', 'mount-attach']], 'SANDBOX_EXEC_BAD_REQUEST', /mount-attach needs the mount's id/);
  for (const id of ['abc', MOUNT.toUpperCase(), `${MOUNT}0`, '../../../../etc/passwd0123456789abcd', `--read-only${'0'.repeat(21)}`]) {
    refused([['v', '1'], ['op', 'mount'], ['id', id]], 'SANDBOX_EXEC_BAD_REQUEST', /32 lowercase hexadecimal digits/);
    refused([['v', '1'], ['op', 'unmount'], ['id', id]], 'SANDBOX_EXEC_BAD_REQUEST', /32 lowercase hexadecimal digits/);
  }
  refused([['v', '1'], ['op', 'mount'], ['id', MOUNT], ['mode', 'rw']], 'SANDBOX_EXEC_BAD_REQUEST', /mode is read-write or read-only/);
  refused([['v', '1'], ['op', 'remount'], ['id', MOUNT]], 'SANDBOX_EXEC_BAD_REQUEST', /mount, mount-attach, mount-direct or unmount/);

  const image = { env: ['PATH=/usr/bin:/bin'], workingDir: '/srv' };
  assert.deepEqual(ctlCommand({ op: 'mount', mountId: MOUNT, readOnly: false }, image), ['/.orbit/init', 'ctl', 'mount', MOUNT]);
  assert.deepEqual(ctlCommand({ op: 'mount', mountId: MOUNT, readOnly: true }, image), ['/.orbit/init', 'ctl', 'mount', MOUNT, '--read-only']);
  assert.deepEqual(ctlCommand({ op: 'mount-attach', mountId: MOUNT }, image), ['/.orbit/init', 'ctl', 'mount-attach', MOUNT]);
  assert.deepEqual(ctlCommand({ op: 'unmount', mountId: MOUNT }, image), ['/.orbit/init', 'ctl', 'unmount', MOUNT]);
});

test('mount-direct: the mount\'s id, and the one ctl it becomes (plan §6.13.3)', () => {
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount-direct'], ['id', MOUNT]])), { op: 'mount-direct', mountId: MOUNT });
  // A mode means nothing here: the mount's own is kept.
  assert.deepEqual(parseExecQuery(q([['v', '1'], ['op', 'mount-direct'], ['id', MOUNT], ['mode', 'read-only']])), { op: 'mount-direct', mountId: MOUNT });
  refused([['v', '1'], ['op', 'mount-direct']], 'SANDBOX_EXEC_BAD_REQUEST', /mount-direct needs the mount's id/);
  for (const id of ['abc', MOUNT.toUpperCase(), `${MOUNT}0`, '--port=1', `../${MOUNT.slice(3)}`]) {
    refused([['v', '1'], ['op', 'mount-direct'], ['id', id]], 'SANDBOX_EXEC_BAD_REQUEST', /32 lowercase hexadecimal digits/);
  }
  assert.deepEqual(ctlCommand({ op: 'mount-direct', mountId: MOUNT }, { env: [], workingDir: null }), ['/.orbit/init', 'ctl', 'mount-direct', MOUNT]);
});

test('a kind-4 frame of the largest fragment is cut out of the stream whole, and one byte more is refused', () => {
  const fragment = Buffer.alloc(MAX_FRAME, 0xa5);
  fragment[0] = 0x01;
  const stream = Buffer.concat([encodeFrame(KIND_MOUNT, fragment), encodeFrame(KIND_MOUNT, Buffer.from([0x00, 0x10]))]);
  const reader = new FrameReader();
  const got = [...reader.push(stream.subarray(0, 70_001)), ...reader.push(stream.subarray(70_001))];
  assert.deepEqual(got.map((f) => f.kind), [KIND_MOUNT, KIND_MOUNT]);
  assert.ok(got[0].payload.equals(fragment) && got[1].payload.equals(Buffer.from([0x00, 0x10])));
  assert.ok(message(KIND_MOUNT, got[0].payload).equals(Buffer.concat([Buffer.from([4]), fragment])), 'to the client: the kind byte, then the fragment as it came');
  assert.throws(() => new FrameReader().push(encodeFrame(KIND_MOUNT, Buffer.alloc(MAX_FRAME + 1))), /a frame of 1048577 bytes/);
});

test('Android query parameters are unique and resume offsets must be safe integers', () => {
  const id = 'b'.repeat(32);
  const parse = (suffix: string) => parseExecQuery(new URLSearchParams('v=1&op=adb&id=' + id + suffix));
  assert.deepEqual(parse(''), { op: 'adb', id, resume: false, offset: 0 });
  assert.deepEqual(parse('&resume=1&offset=9'), { op: 'adb', id, resume: true, offset: 9 });
  for (const suffix of ['&host=localhost', '&offset=0', '&resume=1', '&resume=1&offset=9007199254740992', '&id=' + id]) {
    assert.throws(() => parse(suffix), ExecQueryRefused);
  }
});

// ---- Windows (docs/windows-sandbox-design.md §7) ------------------------------------------------------------------------

test('the kind/op matrix: run, attach, kill and the copies on Linux and Windows, mounts on Linux, adb on Android, screenshot and reset on Android and Windows, and macOS as Windows', () => {
  const ops: Array<ExecRequest['op']> = ['run', 'attach', 'kill', 'tar-in', 'tar-out', 'mount', 'mount-attach', 'mount-direct', 'unmount', 'adb', 'emu-screenshot', 'emu-reset'];
  const code = (op: ExecRequest['op'], kind: SandboxKind) => execKindRefusal(op, kind)?.code ?? 'ok';
  const table = Object.fromEntries(ops.map((op) => [op, [code(op, 'LINUX'), code(op, 'ANDROID'), code(op, 'WINDOWS')]]));
  for (const op of ops) assert.equal(code(op, 'MACOS'), code(op, 'WINDOWS').replace('_WINDOWS_', '_MACOS_'), op);
  const A = 'SANDBOX_ANDROID_ACTION_UNSUPPORTED';
  const W = 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED';
  const R = 'SANDBOX_ANDROID_REQUIRED';
  assert.deepEqual(table, {
    run: ['ok', A, 'ok'], attach: ['ok', A, 'ok'], kill: ['ok', A, 'ok'], 'tar-in': ['ok', A, 'ok'], 'tar-out': ['ok', A, 'ok'],
    mount: ['ok', A, W], 'mount-attach': ['ok', A, W], 'mount-direct': ['ok', A, W], unmount: ['ok', A, W],
    adb: [R, 'ok', W],
    'emu-screenshot': [R, 'ok', 'ok'], 'emu-reset': [R, 'ok', 'ok'],
  });
  // Every refusal names its operation, with the English message §8 gives it.
  assert.deepEqual(execKindRefusal('emu-screenshot', 'LINUX'), { code: R, operation: 'emu-screenshot', message: 'This operation requires an Android, Windows or macOS sandbox.' });
  assert.deepEqual(execKindRefusal('emu-reset', 'LINUX'), { code: R, operation: 'emu-reset', message: 'This operation requires an Android, Windows or macOS sandbox.' });
  assert.deepEqual(execKindRefusal('adb', 'LINUX'), { code: R, operation: 'adb', message: 'This operation requires an Android device.' });
  assert.deepEqual(execKindRefusal('adb', 'WINDOWS'), { code: W, operation: 'adb', message: 'This sandbox runs Windows. Use orbit sandbox exec.' });
  for (const op of ['mount', 'mount-attach', 'unmount'] as const) {
    assert.deepEqual(execKindRefusal(op, 'WINDOWS'), { code: W, operation: op, message: 'Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp.' });
  }
  const M = 'SANDBOX_MACOS_ACTION_UNSUPPORTED';
  assert.deepEqual(execKindRefusal('adb', 'MACOS'), { code: M, operation: 'adb', message: 'This sandbox runs macOS. Use orbit sandbox exec.' });
  assert.deepEqual(execKindRefusal('mount', 'MACOS'), { code: M, operation: 'mount', message: 'Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp.' });
  assert.equal(execKindRefusal('tar-in', 'ANDROID')?.message, 'Sandbox copy requires Linux. Use adb push or adb pull for Android files.');
});

test('a Windows row takes drive-absolute paths only, and a Linux row POSIX ones only', () => {
  for (const path of ['C:\\work', 'C:/work/out.txt', 'd:\\Users\\orbit\\x y.txt', 'C:/']) {
    assert.doesNotThrow(() => pathsFor([['v', '1'], ['op', 'tar-in'], ['path', path]], 'WINDOWS'), path);
    assert.doesNotThrow(() => pathsFor([['v', '1'], ['op', 'tar-out'], ['path', path]], 'WINDOWS'), path);
    assert.doesNotThrow(() => pathsFor([['v', '1'], ['cwd', path], ['argv', 'dir']], 'WINDOWS'), path);
    refusedFor([['v', '1'], ['op', 'tar-in'], ['path', path]], 'LINUX', /path must be an absolute path in the sandbox/);
  }
  const message = new RegExp(WINDOWS_PATH_MESSAGE.replace(/[.]/g, '\\.'));
  for (const path of [
    '/work', 'work', 'C:', 'C:work', '\\\\host\\share\\x', '//host/share/x', '\\\\?\\C:\\work', '\\\\.\\C:\\work', '\\\\.\\PhysicalDrive0',
    'C:\\work\\..\\Windows', 'C:/work/../x', 'C:/..', 'C:\\work\\file.txt:secret', 'C:\\work\\CON', 'C:/work/nul.txt', 'C:\\COM1\\x',
    'C:/work/lpt9.log', 'C:/work/aux ', 'C:/' + 'a'.repeat(4094),
  ]) {
    refusedFor([['v', '1'], ['op', 'tar-out'], ['path', path]], 'WINDOWS', message);
    refusedFor([['v', '1'], ['cwd', path], ['argv', 'dir']], 'WINDOWS', message);
  }
  refusedFor([['v', '1'], ['op', 'tar-in'], ['path', 'C:/work/a\0b']], 'WINDOWS', message);
  refusedFor([['v', '1'], ['op', 'tar-in'], ['path', '/work/a\0b']], 'LINUX', /absolute path/);
  refusedFor([['v', '1'], ['op', 'tar-in'], ['path', '/' + 'a'.repeat(4096)]], 'LINUX', /absolute path/);
  assert.doesNotThrow(() => pathsFor([['v', '1'], ['argv', 'dir']], 'WINDOWS'), 'no cwd: the guest agent picks it');
});

test('a macOS machine takes the verbs with no program, POSIX paths, and the terminal\'s name in the run record', () => {
  const none = { env: [], workingDir: null };
  assert.deepEqual(ctlCommand({ op: 'run', argv: ['sw_vers'], tty: false }, none, 'MACOS'), ['run', '--frames']);
  assert.deepEqual(ctlCommand({ op: 'attach', commandId: '0123456789abcdef', offset: 7 }, none, 'MACOS'), ['attach', '--frames', '0123456789abcdef', '7']);
  assert.deepEqual(ctlCommand({ op: 'kill', commandId: '0123456789abcdef' }, none, 'MACOS'), ['kill', '0123456789abcdef']);
  assert.deepEqual(ctlCommand({ op: 'tar-out', path: '/Users/orbit/work' }, none, 'MACOS'), ['tar-out', '/Users/orbit/work']);
  assert.deepEqual(ctlCommand({ op: 'emu-screenshot' }, none, 'MACOS'), ['screenshot']);
  assert.throws(() => ctlCommand({ op: 'emu-reset', id: 'a'.repeat(32) }, none, 'MACOS'), /reset runs through the sandbox lifecycle/);
  assert.doesNotThrow(() => pathsFor([['v', '1'], ['op', 'tar-in'], ['path', '/Users/orbit/work']], 'MACOS'));
  refusedFor([['v', '1'], ['op', 'tar-in'], ['path', 'C:/work']], 'MACOS', /path must be an absolute path in the sandbox/);
  const said = (record: Buffer) => JSON.parse(record.subarray(5).toString('utf8')) as Record<string, unknown>;
  assert.deepEqual(said(macosRunRecord({ op: 'run', argv: ['sw_vers'], tty: false, cwd: '/tmp' }, [])), { argv: ['sw_vers'], cwd: '/tmp', tty: false });
  assert.deepEqual(said(macosRunRecord({ op: 'run', argv: null, tty: true, rows: 40, cols: 120 }, [])), { env: ['TERM=xterm-256color'], tty: true, rows: 40, cols: 120 });
  assert.deepEqual(said(macosRunRecord({ op: 'run', argv: null, tty: true, term: 'vt100' }, ['A=b'])), { env: ['A=b', 'TERM=vt100'], tty: true });
});

test('what runs in a Windows Pod is orbit-win-init ctl, with the command in the first stdin record and never in the argv', () => {
  const init = '/.orbit/orbit-win-init';
  const none = { env: [], workingDir: null };
  const run: ExecRequest = { op: 'run', argv: ['pwsh', '-Command', 'Get-ChildItem C:\\work'], tty: false, cwd: 'C:\\work' };
  assert.deepEqual(ctlCommand(run, none, 'WINDOWS'), [init, 'ctl', 'run', '--frames']);
  assert.deepEqual(ctlCommand({ op: 'run', argv: null, tty: true, rows: 40, cols: 120 }, none, 'WINDOWS'), [init, 'ctl', 'run', '--frames']);
  assert.deepEqual(ctlCommand({ op: 'attach', commandId: '0123456789abcdef', offset: 4096 }, none, 'WINDOWS'), [init, 'ctl', 'attach', '--frames', '0123456789abcdef', '4096']);
  assert.deepEqual(ctlCommand({ op: 'kill', commandId: '0123456789abcdef' }, none, 'WINDOWS'), [init, 'ctl', 'kill', '0123456789abcdef']);
  assert.deepEqual(ctlCommand({ op: 'tar-in', path: 'C:/work' }, none, 'WINDOWS'), [init, 'ctl', 'tar-in', 'C:/work']);
  assert.deepEqual(ctlCommand({ op: 'tar-out', path: 'C:\\work\\out.txt' }, none, 'WINDOWS'), [init, 'ctl', 'tar-out', 'C:\\work\\out.txt']);
  assert.deepEqual(ctlCommand({ op: 'emu-screenshot' }, none, 'WINDOWS'), [init, 'ctl', 'screenshot']);
  assert.throws(() => ctlCommand({ op: 'emu-reset', id: 'a'.repeat(32) }, none, 'WINDOWS'), /lifecycle/);
  assert.throws(() => ctlCommand({ op: 'mount', mountId: 'a'.repeat(32), readOnly: false }, none, 'WINDOWS'), /no mount/);
  assert.throws(() => ctlCommand({ op: 'adb', id: 'a'.repeat(32), resume: false, offset: 0 }, none, 'WINDOWS'), /no adb/);

  // The run record: one kind-3 frame, as src/vm-init/internal/wire.RunRequest reads it.
  const frames = new FrameReader().push(windowsRunRecord(run as Extract<ExecRequest, { op: 'run' }>, ['A=1']));
  assert.equal(frames.length, 1);
  assert.equal(frames[0].kind, 3);
  assert.deepEqual(JSON.parse(frames[0].payload.toString()), { argv: ['pwsh', '-Command', 'Get-ChildItem C:\\work'], cwd: 'C:\\work', env: ['A=1'], tty: false });
  const shell = new FrameReader().push(windowsRunRecord({ op: 'run', argv: null, tty: true, rows: 40, cols: 120 }, []));
  assert.deepEqual(JSON.parse(shell[0].payload.toString()), { tty: true, rows: 40, cols: 120 }, 'no argv: the agent opens an interactive pwsh in C:\\work');
});
