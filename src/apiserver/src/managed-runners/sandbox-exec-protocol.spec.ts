import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  ctlCommand,
  encodeFrame,
  endMessage,
  ExecQueryRefused,
  FrameReader,
  LOGIN_SHELL,
  parseExecQuery,
  SANDBOX_EXEC_RELEASE,
} from './sandbox-exec-protocol';

// The exec WebSocket's protocol, v=1 (docs/sandbox-design.md §8): the query, the ctl command it becomes, the
// supervisor's frames cut out of a stream, and how a command's end is told. The relay itself is sandbox-exec.pg.spec.ts.

const q = (pairs: Array<[string, string]>) => new URLSearchParams(pairs);
const refused = (pairs: Array<[string, string]>, code: string, message: RegExp) =>
  assert.throws(() => parseExecQuery(q(pairs)), (e: unknown) => e instanceof ExecQueryRefused && e.code === code && message.test(e.message));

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
  refused([['v', '1'], ['cwd', 'work']], 'SANDBOX_EXEC_BAD_REQUEST', /cwd must be an absolute path/);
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
  refused([['v', '1'], ['op', 'tar-out'], ['path', 'relative']], 'SANDBOX_EXEC_BAD_REQUEST', /path must be an absolute path/);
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
