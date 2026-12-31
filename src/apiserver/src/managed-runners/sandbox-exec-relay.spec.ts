/**
 * The exec relay's worktree-mount ops, without a database (sandbox-exec.ts; docs/sandbox-worktree-mount-plan.md
 * §6.2.3, §6.6.3): one ExecRelay behind a WebSocket server made as the route makes its own (EXEC_WS_OPTIONS), a real
 * `ws` client, and a `pods/exec` whose `ctl` side this spec plays. The relay holds no row here, so nothing reads the
 * database; the rows, the cap and the settle pass are sandbox-mount.pg.spec.ts.
 *
 *   1. Kind 4 both ways, byte for byte: every fragment of the mount protocol's golden vectors
 *      (contracts/sandbox-mount/v1/vectors.json, the 1 MiB WRITE's two included), an empty one and one of exactly
 *      MAX_FRAME. To the sandbox each becomes one supervisor frame of kind 4 with the same payload; from the sandbox
 *      each frame's payload reaches the client as it came, whatever chunks `ctl`'s output arrives in. Kinds 1 and 2 and
 *      a kind the relay does not know are not passed. The relay counts the traffic and logs the counts, never a byte.
 *   2. A message of MAX_FRAME + 1 bytes (the kind byte and a full fragment) passes; one byte more closes the socket
 *      with 1009 and nothing of it reaches the sandbox.
 *   3. The supervisor's `end` is told and the socket closes 1000; a `pods/exec` lost under a mount closes 1011 with
 *      the word to reattach; a mount that never reached the sandbox closes 1000, and a reattach that did not, 1011.
 *      A reattach's `attached` reaches the client with the daemon's features, and `direct: true` when offered.
 *   4. A `ctl` without the subcommand (status 2, not a word): the older image's refusal, 409 SANDBOX_MOUNT_UNSUPPORTED
 *      in a control message, and 1000; for mount, mount-attach and unmount alike. A `ctl mount` or `ctl unmount` that
 *      refused in its own words is told in them.
 *   5. A sandbox that does not take its stdin: the client is paused past 4 MiB, and the log says how many bytes the
 *      sandbox took and how long each side waited on the other, so a slow mount stream is placed on one side of the
 *      apiserver or the other (task 359uHmaoUfHEkcWT74oXB).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';

import type { KubeExec, KubeExecOptions } from './kube-client';
import { EXEC_WS_OPTIONS, ExecRelay, MAX_CLIENT_MESSAGE, type RelayDirect, type SandboxExecDeps } from './sandbox-exec';
import { encodeFrame, KIND_CONTROL, KIND_MOUNT, KIND_STDERR, KIND_STDOUT, MAX_FRAME, type ExecRequest } from './sandbox-exec-protocol';
import { SANDBOX_MOUNT_UNSUPPORTED, SANDBOX_MOUNT_UNSUPPORTED_MESSAGE } from './sandbox-mount-records';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WS = require('ws') as {
  WebSocketServer: new (o: typeof EXEC_WS_OPTIONS) => { handleUpgrade(r: IncomingMessage, s: Duplex, h: Buffer, cb: (ws: never) => void): void; close(): void };
  new (url: string): Ws;
};
interface Ws {
  on(e: 'message', l: (d: Buffer) => void): Ws;
  on(e: 'open', l: () => void): Ws;
  on(e: 'close', l: (code: number, reason: Buffer) => void): Ws;
  on(e: 'error', l: (e: Error) => void): Ws;
  send(d: Buffer, cb?: (e?: Error) => void): void;
  close(code?: number): void;
  terminate(): void;
}

const VECTORS = path.resolve(__dirname, '../../../../contracts/sandbox-mount/v1/vectors.json');
const MOUNT = 'a'.repeat(32);

/** The `ctl` side of the relay's `pods/exec`, played by the test. */
interface PlayedExec {
  command: string[];
  stdin: Buffer[];
  stdinClosed: boolean;
  closed: boolean;
  out(chunk: Buffer): void;
  err(text: string): void;
  exit(code: number): void;
  lose(why: string): void;
}

interface Rig {
  exec: Promise<PlayedExec>;
  /** Every message the client got: its kind byte and the rest. */
  got: Array<{ kind: number; payload: Buffer }>;
  controls(): Array<Record<string, unknown>>;
  closed: Promise<{ code: number; reason: string }>;
  send(bytes: Buffer): Promise<void>;
  logs: string[];
  until(pred: () => boolean, what: string): Promise<void>;
}

async function rig(t: { after(fn: () => unknown): void }, request: ExecRequest, kube?: { fails: string }, stdin?: { held: Promise<void> }, direct?: RelayDirect): Promise<Rig> {
  let play!: (exec: PlayedExec) => void;
  const exec = new Promise<PlayedExec>((resolve) => (play = resolve));
  const logs: string[] = [];
  const deps = {
    prisma: {},
    runtime: {
      lifecycle: {
        kube: {
          exec: async (_pod: string, options: KubeExecOptions): Promise<KubeExec> => {
            if (kube) throw new Error(kube.fails);
            let settle!: { resolve: (v: { exitCode: number }) => void; reject: (e: Error) => void };
            const done = new Promise<{ exitCode: number }>((resolve, reject) => (settle = { resolve, reject }));
            done.catch(() => undefined);
            const played: PlayedExec = {
              command: options.command,
              stdin: [],
              stdinClosed: false,
              closed: false,
              out: (chunk) => options.onStdout?.(chunk),
              err: (text) => options.onStderr?.(Buffer.from(text)),
              exit: (exitCode) => settle.resolve({ exitCode }),
              lose: (why) => settle.reject(new Error(why)),
            };
            play(played);
            return {
              write: async (data) => {
                await stdin?.held;
                played.stdin.push(Buffer.from(data));
              },
              closeStdin: () => void (played.stdinClosed = true),
              resize: () => undefined,
              pause: () => undefined,
              resume: () => undefined,
              close: () => void (played.closed = true),
              done,
            };
          },
        },
      },
    },
    log: { log: (m: string) => void logs.push(m), warn: (m: string) => void logs.push(m), error: (m: string) => void logs.push(m) },
    now: () => new Date(),
  } as unknown as SandboxExecDeps;
  const sandbox = { id: 'sandbox-1', accountId: 'account-1', podName: 'sandbox-1-run', imageEnv: [], imageWorkingDir: null };
  const server = http.createServer();
  const wss = new WS.WebSocketServer(EXEC_WS_OPTIONS);
  server.on('upgrade', (req, socket, head) => {
    const relay = new ExecRelay(deps, sandbox, request, null, () => undefined, request.op === 'unmount' ? { execId: 'row-1', mountId: MOUNT, asked: true } : null, null, direct);
    wss.handleUpgrade(req, socket as Duplex, head, (ws) => void relay.start(ws));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const client = new WS(`ws://127.0.0.1:${(server.address() as AddressInfo).port}/`);
  t.after(() => {
    client.terminate();
    wss.close();
    server.closeAllConnections();
    server.close();
  });
  const got: Rig['got'] = [];
  client.on('message', (d) => void got.push({ kind: d[0], payload: Buffer.from(d.subarray(1)) }));
  client.on('error', () => undefined);
  const closed = new Promise<{ code: number; reason: string }>((resolve) => client.on('close', (code, reason) => resolve({ code, reason: reason.toString() })));
  await new Promise<void>((resolve) => client.on('open', () => resolve()));
  return {
    exec,
    got,
    controls: () => got.filter((m) => m.kind === KIND_CONTROL).map((m) => JSON.parse(m.payload.toString()) as Record<string, unknown>),
    closed,
    send: (bytes) => new Promise<void>((resolve) => client.send(bytes, () => resolve())),
    logs,
    until: async (pred, what) => {
      const deadline = Date.now() + 15_000;
      while (!pred()) {
        if (Date.now() > deadline) assert.fail(`${what}: waited 15 s`);
        await new Promise((r) => setTimeout(r, 5));
      }
    },
  };
}

const control = (v: unknown) => encodeFrame(KIND_CONTROL, Buffer.from(JSON.stringify(v)));
const size = (list: Buffer[]) => list.reduce((n, b) => n + b.length, 0);

/** Every kind-4 payload of the golden vectors: a message's own fragments, or its one fragment with no MORE. */
function goldenFragments(): Buffer[] {
  const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { messages: Array<{ name: string; wire: string; fragments?: string[] }> };
  assert.ok(vectors.messages.length >= 50, 'the golden vectors are there');
  const fragments = vectors.messages.flatMap((m) =>
    m.fragments ? m.fragments.map((f) => Buffer.from(f, 'base64')) : [Buffer.concat([Buffer.from([0]), Buffer.from(m.wire, 'base64')])],
  );
  assert.ok(fragments.some((f) => f.length === MAX_FRAME && f[0] === 0x01), 'the 1 MiB WRITE comes as a full fragment with MORE and a second one');
  return fragments;
}

test('1. kind 4 passes both ways byte for byte, counted and never read', async (t) => {
  const fragments = [...goldenFragments(), Buffer.alloc(0), Buffer.from([0xff]), Buffer.alloc(MAX_FRAME, 0x5a)];
  const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false });
  const exec = await r.exec;
  assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'mount', MOUNT]);

  // To the sandbox: one supervisor frame of kind 4 for each message, the payload untouched, in order.
  for (const f of fragments) await r.send(Buffer.concat([Buffer.from([KIND_MOUNT]), f]));
  const framed = Buffer.concat(fragments.map((f) => encodeFrame(KIND_MOUNT, f)));
  await r.until(() => size(exec.stdin) >= framed.length, "the client's fragments at the sandbox");
  assert.ok(Buffer.concat(exec.stdin).equals(framed), "ctl's stdin is the fragments, each in a kind-4 frame, and nothing else");

  // From the sandbox: the same fragments among frames the relay does not pass, in chunks cut anywhere.
  const stream = Buffer.concat([
    control({ mounted: { id: MOUNT, mode: 'read-write' } }),
    ...fragments.flatMap((f, i) => [
      encodeFrame(KIND_MOUNT, f),
      ...(i % 7 === 0 ? [encodeFrame(KIND_STDOUT, Buffer.from('not for the client')), encodeFrame(KIND_STDERR, Buffer.from('nor this')), encodeFrame(9, Buffer.from('nor a kind unknown'))] : []),
    ]),
  ]);
  const cuts = [1, 4, 5, 7, 4096, 3, 65_536, 300_000, 2];
  for (let at = 0, i = 0; at < stream.length; i++) {
    const n = cuts[i % cuts.length];
    exec.out(stream.subarray(at, at + n));
    at += n;
  }
  await r.until(() => r.got.filter((m) => m.kind === KIND_MOUNT).length >= fragments.length, "the sandbox's fragments at the client");
  const mounts = r.got.filter((m) => m.kind === KIND_MOUNT);
  assert.equal(mounts.length, fragments.length);
  mounts.forEach((m, i) => assert.ok(m.payload.equals(fragments[i]), `fragment ${i} (${fragments[i].length} bytes) came as it was sent`));
  assert.deepEqual(r.got.map((m) => m.kind).filter((k) => k !== KIND_MOUNT), [KIND_CONTROL], 'only kind 4 and the relay\'s own control message reach the client');
  assert.deepEqual(r.controls(), [{ id: MOUNT, mode: 'read-write', type: 'mounted' }]);

  // The unmount's end: told, closed 1000, and the traffic logged as counts.
  exec.out(control({ end: { reason: 'unmounted' } }));
  exec.exit(0);
  assert.equal((await r.closed).code, 1000);
  assert.deepEqual(r.controls().at(-1), { type: 'end', reason: 'unmounted' });
  const bytes = size(fragments);
  const line = r.logs.find((l) => l.includes('mount messages'));
  assert.ok(line, r.logs.join('\n'));
  assert.match(line, new RegExp(`${fragments.length} mount messages \\(${bytes} bytes\\) to the sandbox, ${fragments.length} \\(${bytes} bytes\\) from it`));
});

test('2. a message of MAX_FRAME + 1 bytes passes; one byte more is refused with 1009', async (t) => {
  assert.equal(MAX_CLIENT_MESSAGE, MAX_FRAME + 1);
  assert.equal(EXEC_WS_OPTIONS.maxPayload, MAX_FRAME + 1);
  const r = await rig(t, { op: 'mount-attach', mountId: MOUNT });
  const exec = await r.exec;
  assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'mount-attach', MOUNT]);
  const full = Buffer.alloc(MAX_FRAME + 1, 0x11);
  full[0] = KIND_MOUNT;
  await r.send(full);
  await r.until(() => size(exec.stdin) === 5 + MAX_FRAME, 'the full fragment at the sandbox');
  assert.ok(Buffer.concat(exec.stdin).equals(encodeFrame(KIND_MOUNT, full.subarray(1))));

  const over = Buffer.alloc(MAX_FRAME + 2, 0x22);
  over[0] = KIND_MOUNT;
  await r.send(over);
  assert.equal((await r.closed).code, 1009, 'the socket closes: message too big');
  assert.equal(size(exec.stdin), 5 + MAX_FRAME, 'and none of it reached the sandbox');
  assert.ok(exec.stdinClosed && exec.closed, "the relay let go of ctl, whose daemon keeps the mount for a reattach");
});

test('3. the closes: 1000 when the mount is over, 1011 when the connection to the sandbox is lost', async (t) => {
  await t.test("the supervisor's end, with its reason and words", async (t) => {
    const r = await rig(t, { op: 'mount-attach', mountId: MOUNT });
    const exec = await r.exec;
    exec.out(control({ mounted: { id: MOUNT } }));
    exec.out(control({ end: { reason: 'protocol', message: 'the runner sent a fragment out of order' } }));
    exec.exit(1);
    assert.equal((await r.closed).code, 1000);
    assert.deepEqual(r.controls(), [{ id: MOUNT, type: 'mounted' }, { type: 'end', reason: 'protocol', message: 'the runner sent a fragment out of order' }]);
  });
  await t.test('pods/exec lost under a mount: 1011, reattach', async (t) => {
    const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: true });
    const exec = await r.exec;
    assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'mount', MOUNT, '--read-only']);
    exec.out(control({ mounted: { id: MOUNT, mode: 'read-only' } }));
    exec.lose('the stream ended with no status');
    assert.equal((await r.closed).code, 1011);
    assert.deepEqual(r.controls().at(-1), { type: 'error', message: 'connection to the sandbox lost; reattach to the mount (the stream ended with no status)' });
  });
  await t.test('ctl gone with a status and no end, after mounted: 1011 too', async (t) => {
    const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false });
    const exec = await r.exec;
    exec.out(control({ mounted: { id: MOUNT } }));
    exec.exit(137);
    assert.equal((await r.closed).code, 1011);
    assert.match(String(r.controls().at(-1)?.message), /reattach to the mount \(ctl exited 137\)/);
  });
  await t.test('a mount that never reached the sandbox is not one to reattach to: 1000', async (t) => {
    const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false }, { fails: 'connect ECONNREFUSED' });
    assert.equal((await r.closed).code, 1000);
    assert.deepEqual(r.controls(), [{ type: 'error', message: 'The sandbox could not be reached: connect ECONNREFUSED' }]);
  });
  await t.test('a reattach that did not reach the sandbox tries again: 1011', async (t) => {
    const r = await rig(t, { op: 'mount-attach', mountId: MOUNT }, { fails: 'connect ECONNREFUSED' });
    assert.equal((await r.closed).code, 1011);
  });
});

test("3b. a write-behind daemon's list of the changes it had not applied reaches the runner whenever ctl gives one, an empty one too", async (t) => {
  const lists: Array<[string, unknown[]]> = [['a list', [{ id: 7, path: 'a/b' }, { path: 'c' }]], ['an empty list', []]];
  for (const [name, unapplied] of lists) {
    await t.test(`the end of a mount, with ${name}`, async (t) => {
      const r = await rig(t, { op: 'mount-attach', mountId: MOUNT });
      const exec = await r.exec;
      exec.out(control({ mounted: { id: MOUNT } }));
      exec.out(control({ end: { reason: 'lost', message: 'The mount ended.', unapplied } }));
      exec.exit(0);
      assert.equal((await r.closed).code, 1000);
      assert.deepEqual(r.controls().at(-1), { type: 'end', reason: 'lost', message: 'The mount ended.', unapplied });
    });
    await t.test(`an unmount, with ${name}`, async (t) => {
      const r = await rig(t, { op: 'unmount', mountId: MOUNT });
      const exec = await r.exec;
      exec.out(Buffer.from(`${JSON.stringify({ unapplied })}\n`));
      exec.exit(0);
      assert.equal((await r.closed).code, 1000);
      assert.deepEqual(r.controls(), [{ type: 'unmounted', id: MOUNT, unapplied }, { type: 'exit', code: 0 }]);
    });
  }
  await t.test('no list from ctl: none is made up', async (t) => {
    const r = await rig(t, { op: 'unmount', mountId: MOUNT });
    const exec = await r.exec;
    exec.exit(0);
    assert.equal((await r.closed).code, 1000);
    assert.deepEqual(r.controls(), [{ type: 'unmounted', id: MOUNT }, { type: 'exit', code: 0 }]);
  });
});

test("3c. a reattach's `attached` reaches the runner with the daemon's features, and the direct offer when there is one", async (t) => {
  for (const offer of [true, false]) {
    await t.test(offer ? 'offered' : 'not offered', async (t) => {
      const r = await rig(t, { op: 'mount-attach', mountId: MOUNT }, undefined, undefined, { offer });
      const exec = await r.exec;
      exec.out(control({ attached: { id: MOUNT, features: ['mkdir-generation', 'write-behind'] } }));
      await r.until(() => r.controls().length > 0, 'attached');
      assert.deepEqual(r.controls(), [{ id: MOUNT, features: ['mkdir-generation', 'write-behind'], type: 'attached', ...(offer ? { direct: true } : {}) }]);
    });
  }
});

test("4. an older image's ctl (status 2 and not a word) is refused in the plan's words; a refusal in ctl's own words is told in them", async (t) => {
  const requests: ExecRequest[] = [{ op: 'mount', mountId: MOUNT, readOnly: false }, { op: 'mount-attach', mountId: MOUNT }, { op: 'unmount', mountId: MOUNT }];
  for (const request of requests) {
    await t.test(`${request.op}: exit 2`, async (t) => {
      const r = await rig(t, request);
      const exec = await r.exec;
      exec.err('orbit-sandbox-init: unknown ctl command "mount"\n');
      exec.exit(2);
      assert.equal((await r.closed).code, 1000, 'no retry will change it');
      assert.deepEqual(r.controls(), [{ type: 'error', code: SANDBOX_MOUNT_UNSUPPORTED, status: 409, message: SANDBOX_MOUNT_UNSUPPORTED_MESSAGE }]);
      assert.equal(SANDBOX_MOUNT_UNSUPPORTED_MESSAGE, 'This sandbox runs an older base image without mounts. Stop and wake it to use a mount.');
    });
  }
  await t.test('ctl mount refused before mounted, in a control frame', async (t) => {
    const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false });
    const exec = await r.exec;
    exec.out(control({ error: '/work is not empty enough to mount over' }));
    exec.exit(125);
    assert.equal((await r.closed).code, 1000);
    assert.deepEqual(r.controls(), [{ type: 'error', message: '/work is not empty enough to mount over' }]);
  });
  await t.test('ctl mount exited 2 after it spoke: its own refusal, not the older image', async (t) => {
    const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false });
    const exec = await r.exec;
    exec.out(control({ error: 'usage: ctl mount <id> [--read-only]' }));
    exec.exit(2);
    await r.closed;
    assert.deepEqual(r.controls(), [{ type: 'error', message: 'usage: ctl mount <id> [--read-only]' }]);
  });
  await t.test('ctl unmount that failed is told in its words', async (t) => {
    const r = await rig(t, { op: 'unmount', mountId: MOUNT });
    const exec = await r.exec;
    assert.deepEqual(exec.command, ['/.orbit/init', 'ctl', 'unmount', MOUNT]);
    exec.err('orbit-sandbox-init: no mount in this sandbox\n');
    exec.exit(125);
    assert.equal((await r.closed).code, 1000);
    assert.deepEqual(r.controls(), [{ type: 'error', message: 'no mount in this sandbox' }]);
  });
});

test('5. a sandbox slow to take its stdin: the client waits, and the log says where and for how long', async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false }, undefined, { held });
  const exec = await r.exec;
  exec.out(control({ mounted: { id: MOUNT, mode: 'read-write' } }));

  // Six full fragments, past the 4 MiB the relay holds for the sandbox: the last ones wait in the client.
  const fragment = Buffer.alloc(MAX_FRAME, 0x33);
  const sends = Array.from({ length: 6 }, () => r.send(Buffer.concat([Buffer.from([KIND_MOUNT]), fragment])));
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(size(exec.stdin), 0, 'nothing reached the sandbox while it held its stdin');
  release();
  await Promise.all(sends);
  await r.until(() => size(exec.stdin) === 6 * (5 + MAX_FRAME), 'every fragment at the sandbox once it takes its stdin');

  exec.out(control({ end: { reason: 'unmounted' } }));
  exec.exit(0);
  assert.equal((await r.closed).code, 1000);
  const line = r.logs.find((l) => l.includes('mount messages'));
  assert.ok(line, r.logs.join('\n'));
  assert.match(line, new RegExp(`6 mount messages \\(${6 * MAX_FRAME} bytes\\) to the sandbox, 0 \\(0 bytes\\) from it; the sandbox took ${6 * MAX_FRAME} bytes; `));
  const waited = Number(/the client waited (\d+) ms on the sandbox, the sandbox (\d+) ms on the client/.exec(line)?.[1]);
  assert.ok(waited >= 200 && waited < 10_000, `the client's wait is counted (${line})`);
  assert.match(line, /the sandbox 0 ms on the client$/);
});

test("5b. a sandbox that never takes its stdin: what it took and the wait still on are in the log", async (t) => {
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  const r = await rig(t, { op: 'mount', mountId: MOUNT, readOnly: false }, undefined, { held });
  const exec = await r.exec;
  const fragment = Buffer.alloc(MAX_FRAME, 0x44);
  for (let i = 0; i < 5; i++) void r.send(Buffer.concat([Buffer.from([KIND_MOUNT]), fragment]));
  await new Promise((resolve) => setTimeout(resolve, 300));
  exec.lose('the stream ended with no status');
  await r.until(() => r.logs.some((l) => l.includes('mount messages')), 'the relay logged its end');
  const line = r.logs.find((l) => l.includes('mount messages'))!;
  assert.match(line, /to the sandbox, 0 \(0 bytes\) from it; the sandbox took 0 bytes; /);
  const waited = Number(/the client waited (\d+) ms on the sandbox/.exec(line)?.[1]);
  assert.ok(waited >= 100, `a pause still on at the end is counted (${line})`);
  // The paused socket reads the client's close only once the held stdin lets go.
  release();
  assert.equal((await r.closed).code, 1011);
});

test('ADB resume frames preserve binary payloads and stop on a lost pods/exec', async t => {
  const r = await rig(t, { op: 'adb', id: MOUNT, resume: true, offset: 15 });
  const exec = await r.exec;
  assert.deepEqual(exec.command, ['/.orbit/orbit-emu-init', 'ctl', 'adb', 'resume', MOUNT, '15']);
  const started = control({ type: 'started', id: MOUNT, offset: 15, inputOffset: 9 });
  exec.out(started.subarray(0, 2));
  exec.out(started.subarray(2));
  await r.until(() => r.controls().length === 1, 'resume cursor');
  const bytes = Buffer.from([0, 255, 1]);
  await r.send(Buffer.concat([Buffer.from([0]), bytes]));
  await r.until(() => exec.stdin.length === 1, 'device input');
  assert.deepEqual(exec.stdin[0], encodeFrame(0, bytes));
  exec.out(encodeFrame(KIND_STDOUT, bytes));
  await r.until(() => r.got.length === 2, 'device output');
  assert.deepEqual(r.got[1].payload, bytes);
  exec.lose('handover');
  assert.equal((await r.closed).code, 1011);
});
