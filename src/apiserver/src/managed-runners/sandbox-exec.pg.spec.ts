/**
 * The sandbox exec relay (sandbox-exec.ts, sandbox-exec-protocol.ts, sandbox-exec-records.ts; docs/sandbox-design.md
 * §8; task T13) on two production apiservers — `build/main.js`, the whole AppModule, as child processes on one real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-exec.pg.spec.ts
 *
 * Each server's sandbox runtime is the real SandboxLifecycle with no worker, and a Kubernetes client whose `pods/exec`
 * reaches a stand-in for the run Pod's supervisor in this process (FakeSupervisor): it speaks `ctl run|attach
 * --frames` as src/sandbox-init does (records, offsets, `started`, `exit`, a client gone when its stdin ends, the
 * unattached kill after UNATTACHED_MS rather than 10 minutes), and `ctl status|kill|tar-in|tar-out`. Every frame it
 * sends is cut in two messages, so the relay must put frames back together. The real supervisor under gVisor is the
 * lab's (T13's lab run); this is the relay, its rows and its rules.
 *
 *   1. Version: v=2, and no v, are refused 400 SANDBOX_EXEC_VERSION, naming the release to update to; nothing runs.
 *   2. Who: no credential, a personal access token, a forged runner token 401; another account's runner and login
 *      404; a session header naming a session on another runner 403; a sandbox not running 409.
 *   3. `false` exits 1: started with an id, exit {code 1}, socket closed 1000; its row EXITED with exit code 1, the
 *      session recorded, the command id kept, no command line stored; last_exec_at set.
 *   4. An interactive shell (tty, no argv: the login shell): a prompt, a command typed and answered, `exit 3` ends it.
 *   5. stdin to a command and its end: `cat` echoes and exits 0 when stdin closes.
 *   6. The cap: 8 clients attached over both apiservers, the 9th refused 429 SANDBOX_EXEC_TOO_MANY on either; one
 *      leaves and the next is taken. A row whose relay stopped beating counts for nothing.
 *   7. A client killed outright: the supervisor sees it gone at once, kills the command after its unattached limit, and
 *      a reattach is told `killed` KILLED_UNATTACHED with code 255; the settle pass records the row KILLED_UNATTACHED.
 *   8. op=kill kills a running command by its id; its attached client is told `killed` KILLED.
 *   9. Copies: tar-in then tar-out of the same bytes; a tar-out of a missing path ends with the helper's code.
 *  10. A handover: a command started through apiserver A, A stopped as a deploy stops it (SIGTERM), the client's
 *      socket closed 1012; the client reattaches through B with its id and offset, gets the rest of the output from
 *      exactly there, and the test's own exit code, 7.
 *  11. A handover with copies in flight: the stop does not cut them — one that ends inside COPY_DRAIN_MS finishes
 *      with its exit 0 and a clean close; one still streaming past it is closed 1012, told to retry the copy.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';

import { toUuid, uuidToBase62 } from '@orbit/shared';
import { RunnerStatus, SessionDispatchOrigin, type PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { call, startApiserver, type Apiserver } from '../auth/pat-test-apiserver';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
// The child apiserver preload requires this file from the specs-only build.
import '../test-support/managed-runner-profile.fixture';
import { settleExec, type SupervisorCommand } from './sandbox-exec-records';
import { SANDBOX_EXEC_RELEASE } from './sandbox-exec-protocol';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const BUILD = path.resolve(__dirname, '..');
const UNATTACHED_MS = 2_000;

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WS = require('ws') as {
  WebSocketServer: new (o: { noServer: true }) => { handleUpgrade(r: IncomingMessage, s: Duplex, h: Buffer, cb: (ws: Ws) => void): void };
  new (url: string, o?: { headers?: Record<string, string> }): Ws;
};
interface Ws {
  readyState: number;
  on(e: 'message', l: (d: Buffer) => void): Ws;
  on(e: 'open', l: () => void): Ws;
  on(e: 'close', l: (code: number, reason: Buffer) => void): Ws;
  on(e: 'error', l: (e: Error) => void): Ws;
  on(e: 'unexpected-response', l: (req: unknown, res: IncomingMessage) => void): Ws;
  send(d: Buffer, cb?: (e?: Error) => void): void;
  close(code?: number): void;
  terminate(): void;
}

/** The children's sandbox runtime: the real lifecycle, no worker, and a `pods/exec` that reaches this process. */
const PRELOAD = String.raw`'use strict';
const Module = require('module');
const load = Module._load;
Module._load = function (request) {
  const exported = load.apply(this, arguments);
  if (/(^|[\\/])sandbox-worker(\.js)?$/.test(request) && exported && !exported.__specPatched) {
    exported.__specPatched = true;
    exported.createSandboxRuntime = (deps) => {
      const build = process.env.SPEC_BUILD_DIR;
      const WS = Module.createRequire(build + '/main.js')('ws');
      const { SandboxLifecycle } = require(build + '/managed-runners/sandbox-lifecycle.js');
      const { testManagedRunnerProfile } = require(build + '/test-support/managed-runner-profile.fixture.js');
      const nothing = () => new Proxy(function () {}, { get: (_t, key) => (key === 'then' ? undefined : nothing()), apply: async () => undefined });
      const exec = (pod, o) => new Promise((resolve, reject) => {
        const u = new URL(process.env.SPEC_BRIDGE + '/exec');
        u.searchParams.set('pod', pod);
        for (const c of o.command) u.searchParams.append('command', c);
        if (o.container) u.searchParams.set('container', o.container);
        if (o.stdin) u.searchParams.set('stdin', '1');
        const ws = new WS(u.toString());
        let status = null;
        let settle;
        const done = new Promise((res, rej) => { settle = { res, rej }; });
        done.catch(() => undefined);
        ws.on('open', () => resolve({
          write: (d) => new Promise((ok, no) => (ws.readyState === 1 ? ws.send(Buffer.concat([Buffer.from([0]), d]), (e) => (e ? no(e) : ok())) : no(new Error('the stream is closed')))),
          closeStdin: () => { if (ws.readyState === 1) ws.send(Buffer.from([255, 0])); },
          resize() {},
          pause: () => ws.pause(),
          resume: () => ws.resume(),
          close: () => { ws.resume(); ws.close(1000); },
          done,
        }));
        ws.on('message', (d) => {
          if (d[0] === 1) o.onStdout && o.onStdout(d.subarray(1));
          else if (d[0] === 2) o.onStderr && o.onStderr(d.subarray(1));
          else if (d[0] === 3) status = JSON.parse(d.subarray(1).toString());
        });
        ws.on('error', (e) => reject(e));
        ws.on('close', () => (status ? settle.res({ exitCode: status.code }) : settle.rej(new Error('the stream ended with no status'))));
      });
      const kube = { namespace: 'orbit-cloud-sandboxes', exec, pods: nothing(), persistentVolumeClaims: nothing(), listVolumeAttachments: async () => [] };
      const images = { resolve: async () => { throw new Error('no registry in this spec'); } };
      const quiet = { log() {}, warn() {}, error() {} };
      const profile = testManagedRunnerProfile({ sandbox: true });
      const lifecycle = new SandboxLifecycle(deps.prisma, kube, profile, images, { log: quiet });
      // The switch on (enabled), whatever the server environment says; no readiness and no sweep.
      return { enabled: true, lifecycle, readiness: null, sweep: null, worker: { start() {}, async stop() {} } };
    };
  }
  return exported;
};
`;

// ── the stand-in supervisor ────────────────────────────────────────────────────────────────────────────────────────

const frame = (kind: number, payload: Buffer) => {
  const b = Buffer.alloc(5 + payload.length);
  b[0] = kind;
  b.writeUInt32BE(payload.length, 1);
  payload.copy(b, 5);
  return b;
};
const control = (v: unknown) => frame(3, Buffer.from(JSON.stringify(v)));
/** A 1×1 PNG, as `orbit-win-init ctl screenshot` writes one. */
const WINDOWS_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

interface Ended {
  code?: number;
  signal?: number;
  killed?: string;
  at: string;
  offset: number;
}

class FakeCommand {
  readonly records: Buffer[] = [];
  readonly starts: number[] = [];
  size = 0;
  end: Ended | null = null;
  attached = 0;
  detachedAt = Date.now();
  private readonly watchers = new Set<() => void>();
  private timers: NodeJS.Timeout[] = [];
  private line = '';

  constructor(
    readonly id: string,
    readonly argv: string[],
    readonly tty: boolean,
  ) {
    const [name, a1, a2] = argv;
    if (name === 'false') this.finish({ code: 1 });
    else if (name === 'fake-sleep') {
      this.write(1, 'first\n');
      this.timers.push(setTimeout(() => (this.write(1, 'slept\n'), this.finish({ code: Number(a2) })), Number(a1)));
    } else if (name === '/bin/sh' && tty) this.write(1, '# ');
  }

  write(kind: number, text: string | Buffer): void {
    const rec = frame(kind, Buffer.isBuffer(text) ? text : Buffer.from(text));
    this.starts.push(this.size);
    this.records.push(rec);
    this.size += rec.length;
    this.notify();
  }

  finish(how: { code?: number; signal?: number; killed?: string }): void {
    if (this.end) return;
    for (const t of this.timers) clearTimeout(t);
    this.end = { ...how, at: new Date().toISOString(), offset: this.size };
    this.notify();
  }

  stdin(payload: Buffer): void {
    if (this.end) return;
    const [name] = this.argv;
    if (name === 'cat') {
      if (payload.length === 0) this.finish({ code: 0 });
      else this.write(1, payload);
    } else if (name === '/bin/sh' && this.tty) {
      this.write(1, payload); // the terminal's echo
      this.line += payload.toString();
      let at: number;
      while ((at = this.line.indexOf('\r')) >= 0 || (at = this.line.indexOf('\n')) >= 0) {
        const typed = this.line.slice(0, at).trim();
        this.line = this.line.slice(at + 1);
        this.write(1, '\r\n');
        const exit = /^exit (\d+)$/.exec(typed);
        if (exit) return this.finish({ code: Number(exit[1]) });
        const echo = /^echo (.*)$/.exec(typed);
        if (echo) this.write(1, `${echo[1]}\r\n`);
        this.write(1, '# ');
      }
    }
  }

  watch(fn: () => void): () => void {
    this.watchers.add(fn);
    return () => this.watchers.delete(fn);
  }

  private notify(): void {
    for (const fn of [...this.watchers]) fn();
  }
}

class FakeSupervisor {
  readonly commands = new Map<string, FakeCommand>();
  readonly files = new Map<string, Buffer>();
  readonly seen: string[][] = [];
  /** Each Windows `pods/exec`: its container and argv, and a run's first stdin record as PID 1 read it. */
  readonly windows: Array<{ container: string | null; command: string[]; record?: Record<string, unknown> }> = [];
  private seq = 0;
  private readonly sweep = setInterval(() => {
    for (const c of this.commands.values()) {
      if (!c.end && c.attached === 0 && Date.now() - c.detachedAt >= UNATTACHED_MS) c.finish({ signal: 9, killed: 'KILLED_UNATTACHED' });
    }
  }, 200);

  close(): void {
    clearInterval(this.sweep);
  }

  /**
   * A `pods/exec` of `orbit-win-init ctl` (docs/windows-sandbox-design.md §4, §7): the allowlisted argv only, in
   * container vm. A run reads its command from the first stdin record, a kind-3 frame, before anything else; then it,
   * attach, kill and the copies behave as the Linux supervisor's, and screenshot answers a PNG.
   */
  private serveWindows(command: string[], ws: Ws, container: string | null): void {
    const seen: { container: string | null; command: string[]; record?: Record<string, unknown> } = { container, command };
    this.windows.push(seen);
    assert.equal(command[1], 'ctl');
    const [op, ...args] = command.slice(2);
    const linux = (rest: string[]) => this.serve(['/.orbit/init', 'ctl', ...rest], ws, null, true);
    if (op === 'screenshot') {
      const say = (kind: number, payload: Buffer) => ws.readyState === 1 && ws.send(Buffer.concat([Buffer.from([kind]), payload]));
      say(1, WINDOWS_PNG);
      say(3, Buffer.from(JSON.stringify({ code: 0 })));
      ws.close(1000);
      return;
    }
    if (op !== 'run') return linux([op, ...args]);
    assert.deepEqual(args, ['--frames'], 'the command never travels in the argv');
    let first: Buffer | null = Buffer.alloc(0);
    ws.on('message', (d) => {
      if (first === null) return;
      assert.equal(d[0], 0, 'the run record is stdin');
      first = Buffer.concat([first, d.subarray(1)]);
      if (first.length < 5 || first.length < 5 + first.readUInt32BE(1)) return;
      assert.equal(first[0], 3, 'the first stdin record is kind 3, the command');
      assert.equal(first.length, 5 + first.readUInt32BE(1), 'and nothing of the client came before or with it');
      const record = JSON.parse(first.subarray(5).toString()) as { argv?: string[]; cwd?: string; tty?: boolean };
      seen.record = record;
      first = null;
      const argv = record.argv ?? ['/bin/sh'];
      linux(['run', '--frames', ...(record.tty ? ['--tty'] : []), '--', ...argv]);
    });
  }

  /** One `pods/exec`: `ws` is the relay's side, as the kubelet would carry it. */
  serve(command: string[], ws: Ws, container: string | null = null, fromWindows = false): void {
    if (command[0] === '/.orbit/orbit-win-init') return this.serveWindows(command, ws, container);
    if (!fromWindows) this.seen.push(command);
    const say = (kind: number, payload: Buffer) => ws.readyState === 1 && ws.send(Buffer.concat([Buffer.from([kind]), payload]));
    const exit = (code: number) => {
      say(3, Buffer.from(JSON.stringify({ code })));
      ws.close(1000);
    };
    if (command[0] === '/.orbit/orbit-emu-init' && command[2] === 'adb') {
      say(1, control({ type: 'started', id: command[4], offset: Number(command[5]), inputOffset: 0 }));
      return;
    }
    assert.equal(command[0], '/.orbit/init');
    assert.equal(command[1], 'ctl');
    const op = command[2];
    if (op === 'status') {
      const commands = [...this.commands.values()].map((c) => ({ id: c.id, state: c.end ? 'ended' : 'running', attached: c.attached, exit: c.end }));
      say(1, Buffer.from(JSON.stringify({ state: 'confined', commandsRunning: commands.filter((c) => c.state === 'running').length, commands })));
      return exit(0);
    }
    if (op === 'kill') {
      const c = this.commands.get(command[3]);
      if (!c) {
        say(2, Buffer.from(`orbit-sandbox-init: no command "${command[3]}" in this sandbox\n`));
        return exit(125);
      }
      c.finish({ signal: 9, killed: 'KILLED' });
      say(1, Buffer.from(JSON.stringify({ processes: 1, left: 0 })));
      return exit(0);
    }
    if (op === 'tar-in') {
      const parts: Buffer[] = [];
      ws.on('message', (d) => {
        if (d[0] === 0) parts.push(d.subarray(1));
        else if (d[0] === 255) {
          this.files.set(command[3], Buffer.concat(parts));
          exit(0);
        }
      });
      return;
    }
    if (op === 'tar-out') {
      const bytes = this.files.get(command[3]);
      if (!bytes) {
        say(2, Buffer.from(`orbit-sandbox-init: ${command[3]}: no such file or directory\n`));
        return exit(1);
      }
      say(1, bytes.subarray(0, 3));
      say(1, bytes.subarray(3));
      return exit(0);
    }
    assert.ok(op === 'run' || op === 'attach', op);
    assert.equal(command[3], '--frames', 'the relay runs ctl with --frames');
    let c: FakeCommand | undefined;
    let offset = 0;
    if (op === 'run') {
      const dash = command.indexOf('--', 4);
      c = new FakeCommand(`cmd${++this.seq}${RUN}`, command.slice(dash + 1), command.slice(4, dash).includes('--tty'));
      this.commands.set(c.id, c);
    } else {
      c = this.commands.get(command[4]);
      offset = Number(command[5] ?? 0);
      if (!c) return (this.sendFrame(ws, control({ error: `no command "${command[4]}" in this sandbox` })), exit(125));
      if (!c.starts.includes(offset) && offset !== c.size) {
        return (this.sendFrame(ws, control({ error: `offset ${offset} is not the start of a record of command ${c.id}` })), exit(125));
      }
    }
    const cmd = c;
    cmd.attached++;
    let gone = false;
    const detach = () => {
      if (gone) return;
      gone = true;
      cmd.attached--;
      if (cmd.attached === 0) cmd.detachedAt = Date.now();
      unwatch();
    };
    this.sendFrame(ws, control({ started: { id: cmd.id, offset } }));
    let next = cmd.starts.indexOf(offset);
    if (next < 0) next = cmd.records.length;
    const pump = () => {
      if (gone) return;
      while (next < cmd.records.length) this.sendFrame(ws, cmd.records[next++]);
      if (cmd.end) {
        this.sendFrame(ws, control({ exit: cmd.end }));
        detach();
        const e = cmd.end;
        exit(e.killed === 'KILLED_UNATTACHED' || (e.killed === 'SANDBOX_STOPPED' && e.code === undefined) ? 255 : (e.code ?? 128 + (e.signal ?? 0)));
      }
    };
    const unwatch = cmd.watch(pump);
    // The client's stdin: frames; their end (close-stream, or the connection gone) is the client leaving.
    let pending = Buffer.alloc(0);
    ws.on('message', (d) => {
      if (d[0] === 255) {
        detach();
        ws.close(1000);
        return;
      }
      if (d[0] !== 0) return;
      pending = Buffer.concat([pending, d.subarray(1)]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32BE(1)) {
        const n = pending.readUInt32BE(1);
        if (pending[0] === 0) cmd.stdin(Buffer.from(pending.subarray(5, 5 + n)));
        pending = pending.subarray(5 + n);
      }
    });
    ws.on('close', detach);
    pump();
  }

  /** A frame in two messages, cut where it falls, as a pipe may deliver it. */
  private sendFrame(ws: Ws, bytes: Buffer): void {
    if (ws.readyState !== 1) return;
    const cut = Math.max(1, Math.floor(bytes.length / 2));
    ws.send(Buffer.concat([Buffer.from([1]), bytes.subarray(0, cut)]));
    ws.send(Buffer.concat([Buffer.from([1]), bytes.subarray(cut)]));
  }
}

// ── an exec client, as `orbit sandbox exec` will be ────────────────────────────────────────────────────────────────

interface ExecClient {
  ws: Ws;
  out: string;
  controls: Array<Record<string, unknown>>;
  offset: number;
  closeReason: string;
  closed: Promise<number>;
  waitFor(pred: () => boolean, what: string, ms?: number): Promise<void>;
  send(kind: number, payload: Buffer | string): void;
}
type Opened = { ok: true; client: ExecClient } | { ok: false; status: number; body: Record<string, unknown> };

/** Every client socket the spec opens, ended at teardown. */
const clientSockets = new Set<Ws>();

function openExec(server: Apiserver, sandbox: string, query: Array<[string, string]>, headers: Record<string, string> = {}): Promise<Opened> {
  const q = new URLSearchParams(query);
  return new Promise((resolve, reject) => {
    const ws = new WS(`ws://127.0.0.1:${server.port}/api/sandboxes/${sandbox}/exec?${q}`, { headers });
    clientSockets.add(ws);
    const client: ExecClient = {
      ws,
      out: '',
      controls: [],
      offset: 0,
      closeReason: '',
      closed: (() => {
        const closed = new Promise<number>((r, j) => {
          ws.on('close', (code, reason) => {
            client.closeReason = reason.toString();
            r(code);
          });
          setTimeout(() => j(new Error(`the socket did not close within 30 s; out=${JSON.stringify(client.out.slice(-200))} controls=${JSON.stringify(client.controls)}`)), 30_000).unref();
        });
        closed.catch(() => undefined); // awaited where a case needs it
        return closed;
      })(),
      async waitFor(pred, what, ms = 15_000) {
        const deadline = Date.now() + ms;
        while (!pred()) {
          if (Date.now() > deadline) assert.fail(`${what}: waited ${ms} ms; out=${JSON.stringify(client.out)} controls=${JSON.stringify(client.controls)}`);
          await new Promise((r) => setTimeout(r, 25));
        }
      },
      send(kind, payload) {
        ws.send(Buffer.concat([Buffer.from([kind]), Buffer.isBuffer(payload) ? payload : Buffer.from(payload)]));
      },
    };
    ws.on('message', (d) => {
      const kind = d[0];
      const payload = d.subarray(1);
      if (kind === 1 || kind === 2) {
        client.out += payload.toString();
        client.offset += 5 + payload.length;
      } else if (kind === 3) {
        const m = JSON.parse(payload.toString()) as Record<string, unknown>;
        if (m.type === 'started') client.offset = m.offset as number;
        client.controls.push(m);
      }
    });
    ws.on('open', () => resolve({ ok: true, client }));
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => resolve({ ok: false, status: res.statusCode ?? 0, body: body ? JSON.parse(body) : {} }));
    });
    ws.on('error', (e) => {
      if (!/Unexpected server response/.test(e.message)) reject(e);
    });
  });
}

const opened = (o: Opened): ExecClient => {
  if (!o.ok) assert.fail(`refused ${o.status}: ${JSON.stringify(o.body)}`);
  return o.client;
};
const last = (c: ExecClient) => c.controls[c.controls.length - 1];

test('sandbox exec relay: version, auth, exit codes, a shell, the cap, unattached kill, kill, copies and a handover', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const supervisor = new FakeSupervisor();
  /** Every socket either side of the relay, ended at teardown so that nothing holds the run open. */
  const sockets = new Set<Ws>();
  const servers: Apiserver[] = [];
  const bridge = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = new WS.WebSocketServer({ noServer: true });
  bridge.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url ?? '/', 'http://bridge');
    wss.handleUpgrade(req, socket as Duplex, head, (ws) => {
      sockets.add(ws);
      supervisor.serve(u.searchParams.getAll('command'), ws, u.searchParams.get('container'));
    });
  });
  await new Promise<void>((r) => bridge.listen(0, '127.0.0.1', () => r()));
  t.after(async () => {
    for (const ws of [...sockets, ...clientSockets]) ws.terminate();
    for (const server of servers) await server.stop();
    supervisor.close();
    for (const ws of sockets) ws.terminate();
    bridge.closeAllConnections();
    bridge.close();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const scratch = path.join(tmpdir(), `sandbox-exec-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const account = async (name: string) => {
    const user = { id: randomUUID(), email: `${name}-${RUN}@sandbox-exec.invalid`, password: `pw-${name}-${RUN}` };
    await sql.query(`INSERT INTO "user" (id, email, name, password_hash, role) VALUES ($1, $2, $3, $4, 'MEMBER')`, [user.id, user.email, name, hashPassword(user.password)]);
    return user;
  };
  const a = await account('owner');
  const b = await account('stranger');
  const runner = async (ownerId: string, name: string) => {
    const token = generateToken(32);
    const id = randomUUID();
    await prisma.runner.create({ data: { id, ownerId, name: `machine ${name} ${RUN}`, tokenHash: sha256(token), status: RunnerStatus.ONLINE, lastHeartbeatAt: new Date() } });
    return { id, token };
  };
  const r1 = await runner(a.id, 'r1');
  const r2 = await runner(a.id, 'r2');
  const rb = await runner(b.id, 'b');
  const session = async (ownerId: string, runnerId: string) =>
    (await prisma.session.create({
      data: {
        ownerId, creatorId: ownerId, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
        title: `sandbox exec ${RUN}`, prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: 'auto',
      },
      select: { id: true },
    })).id;
  const s1 = await session(a.id, r1.id);
  const sOther = await session(a.id, r2.id);

  const JWT_SECRET = `sandbox-exec-${randomUUID()}`;
  // COPY_DRAIN_MS short so the handover cases wait seconds, not the production 15.
  const env = { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD, SPEC_BRIDGE: `ws://127.0.0.1:${(bridge.address() as AddressInfo).port}`, ORBIT_SANDBOX_COPY_DRAIN_MS: '4000' };
  const A = await startApiserver(url, JWT_SECRET, env);
  servers.push(A);
  const B = await startApiserver(url, JWT_SECRET, env);
  servers.push(B);

  const login = async (user: { email: string; password: string }) => {
    const reply = await call(B, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
    assert.equal(reply.status, 201, reply.text);
    return reply.json.accessToken as string;
  };
  const ownerA = await login(a);
  const ownerB = await login(b);
  const issued = await call(B, 'POST', '/api/access-tokens', ownerA, { name: `exec ${RUN}`, scopes: ['tasks:read'], expiresInDays: 30 });
  assert.equal(issued.status, 201, issued.text);
  const pat: string = issued.json.token;

  /** A sandbox of A's, RUNNING with a run Pod, as the worker leaves one. */
  const runningSandbox = async () => {
    const reply = await call(B, 'POST', '/api/runner/sandboxes', r1.token, { purpose: 'Run commands through the exec relay' }, { 'x-orbit-session-id': uuidToBase62(s1) });
    assert.equal(reply.status, 202, reply.text);
    const id = toUuid(reply.json.id as string);
    await sql.query(
      `UPDATE managed_sandbox SET state = 'RUNNING', has_run = true, pod_name = $2, run_started_at = now(), stops_at = now() + interval '2 hours',
         reserved_pods = 0, reserved_disk_gib = 0, image_env = $3::jsonb, image_working_dir = '/work' WHERE id = $1`,
      [id, `sandbox-${id}-run`, JSON.stringify(['PATH=/usr/bin:/bin', 'SECRET_IN_IMAGE_ENV=from-the-image'])],
    );
    return { id, spelled: uuidToBase62(id) };
  };
  const asRunner = (r: { token: string }, sessionId?: string) => ({ authorization: `Bearer ${r.token}`, ...(sessionId ? { 'x-orbit-session-id': uuidToBase62(sessionId) } : {}) });
  const run = (argv: string[], extra: Array<[string, string]> = []): Array<[string, string]> => [['v', '1'], ...argv.map((w): [string, string] => ['argv', w]), ...extra];
  const execRows = async (sandboxId: string) => (await sql.query(`SELECT * FROM managed_sandbox_exec WHERE sandbox_id = $1 ORDER BY started_at`, [sandboxId])).rows;

  /** The row of command `id`, once `pred` holds of it: the relay writes it just after it tells the client. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rowOf = async (sandboxId: string, id: string, pred: (row: any) => boolean) => {
    for (let i = 0; ; i++) {
      const row = (await execRows(sandboxId)).find((r) => r.command_id === id);
      if (row && pred(row)) return row;
      if (i > 100) assert.fail(`the row of ${id} never matched: ${JSON.stringify(row)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };

  const sbx = await runningSandbox();

  await t.test('1. a version this apiserver does not speak is refused with the release to update to', async () => {
    const before = supervisor.seen.length;
    for (const v of [['v', '2'], ['v', '0']] as Array<[string, string]>) {
      const refused = await openExec(B, sbx.spelled, [v, ['argv', 'false']], asRunner(r1, s1));
      assert.equal(refused.ok, false);
      if (refused.ok) return;
      assert.equal(refused.status, 400);
      assert.equal(refused.body.code, 'SANDBOX_EXEC_VERSION');
      assert.match(String(refused.body.message), new RegExp(`Update this runner to ${SANDBOX_EXEC_RELEASE.replace(/\./g, '\\.')} to use sandboxes\\.`));
      assert.match(String(refused.body.message), new RegExp(`protocol v=${v[1]}`));
    }
    const none = await openExec(B, sbx.spelled, [['argv', 'false']], asRunner(r1, s1));
    assert.ok(!none.ok && none.status === 400 && none.body.code === 'SANDBOX_EXEC_VERSION', JSON.stringify(none));
    assert.equal(supervisor.seen.length, before, 'nothing ran in the sandbox');
    assert.equal((await execRows(sbx.id)).length, 0, 'and nothing was recorded');
  });

  await t.test('2. who may exec: runner credentials, the session rule, another account, a sandbox not running', async () => {
    const q = run(['false']);
    const status = async (headers: Record<string, string>, id = sbx.spelled) => {
      const o = await openExec(B, id, q, headers);
      if (o.ok) {
        o.client.ws.terminate();
        return 101;
      }
      return o.status;
    };
    assert.equal(await status({}), 401, 'no credential');
    assert.equal(await status({ authorization: `Bearer ${pat}` }), 401, 'a personal access token');
    assert.equal(await status({ authorization: 'Bearer not-a-runner-token' }), 401, 'a forged runner token');
    assert.equal(await status(asRunner(rb)), 404, "another account's runner");
    const byLogin = await openExec(B, sbx.spelled, [...q, ['access_token', ownerB]]);
    assert.ok(!byLogin.ok && byLogin.status === 404, "another account's web login");
    assert.equal(await status(asRunner(r1, sOther)), 403, 'a session header naming a session on another runner');
    assert.equal(await status(asRunner(r1), uuidToBase62(randomUUID())), 404, 'a sandbox that does not exist');
    const stopped = await runningSandbox();
    await sql.query(`UPDATE managed_sandbox SET state = 'STOPPED' WHERE id = $1`, [stopped.id]);
    assert.equal(await status(asRunner(r1), stopped.spelled), 409, 'a stopped sandbox');
    await sql.query(`UPDATE managed_sandbox SET state = 'PURGED' WHERE id = $1`, [stopped.id]);
    assert.equal(await status(asRunner(r1), stopped.spelled), 404, 'a purged one is gone');
    const owner = opened(await openExec(B, sbx.spelled, [...q, ['access_token', ownerA]]));
    await owner.closed;
    assert.deepEqual(last(owner), { type: 'exit', code: 1 }, "the owner's web login may exec");
  });

  await t.test('Linux commands, copies and mounts on a device return a kind-specific 400', async () => {
    const device = await runningSandbox();
    await sql.query(`UPDATE managed_sandbox SET kind = 'ANDROID', android_profile = 'api36-phone', pvc_name = null,
      disk_gib = 0, reserved_attachments = 0 WHERE id = $1`, [device.id]);
    for (const [op, extra] of [['run', []], ['tar-in', [['path', '/work']]], ['tar-out', [['path', '/work']]],
      ['mount', [['id', '0'.repeat(32)]]]] as Array<[string, [string, string][]]>) {
      const result = await openExec(B, device.spelled, [['v', '1'], ['op', op], ...extra], asRunner(r1, s1));
      assert.ok(!result.ok);
      assert.deepEqual([result.status, result.body.code, result.body.operation], [400, 'SANDBOX_ANDROID_ACTION_UNSUPPORTED', op]);
    }
    assert.deepEqual(await execRows(device.id), []);
  });

  await t.test('a Windows sandbox: the kind/op matrix, its paths, and run, copies and a screenshot through orbit-win-init in container vm', async () => {
    const win = await runningSandbox();
    await sql.query(`UPDATE managed_sandbox SET kind = 'WINDOWS', windows_profile = 'win11-dev', pvc_name = null,
      disk_gib = 0, reserved_attachments = 0, image_env = '[]'::jsonb, image_working_dir = null WHERE id = $1`, [win.id]);
    const before = supervisor.windows.length;
    const refusal = async (query: Array<[string, string]>) => {
      const o = await openExec(B, win.spelled, [['v', '1'], ...query], asRunner(r1, s1));
      assert.ok(!o.ok, JSON.stringify(query));
      return [o.status, o.body.code, o.body.operation ?? null, o.body.message];
    };
    const mountMessage = 'Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp.';
    assert.deepEqual(await refusal([['op', 'mount'], ['id', '0'.repeat(32)]]), [400, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', 'mount', mountMessage]);
    assert.deepEqual(await refusal([['op', 'mount-attach'], ['id', '0'.repeat(32)]]), [400, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', 'mount-attach', mountMessage]);
    assert.deepEqual(await refusal([['op', 'unmount']]), [400, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', 'unmount', mountMessage]);
    assert.deepEqual(await refusal([['op', 'adb'], ['id', 'a'.repeat(32)]]), [400, 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', 'adb', 'This sandbox runs Windows. Use orbit sandbox exec.']);
    const pathMessage = 'A Windows sandbox path is drive-absolute, as in C:/work/out.txt.';
    for (const bad of ['/work', '\\\\host\\share', 'C:\\work\\..\\x', 'C:/work/NUL']) {
      assert.deepEqual(await refusal([['op', 'tar-out'], ['path', bad]]), [400, 'SANDBOX_EXEC_BAD_REQUEST', null, pathMessage], bad);
    }
    assert.deepEqual(await refusal([['argv', 'cmd'], ['cwd', '/work']]), [400, 'SANDBOX_EXEC_BAD_REQUEST', null, pathMessage]);
    assert.equal(supervisor.windows.length, before, 'no refusal reached the sandbox');

    // A run: the command in the first stdin record, the client's stdin after it even when sent at once.
    const c = opened(await openExec(B, win.spelled, run(['cat'], [['cwd', 'C:\\work']]), asRunner(r1, s1)));
    c.send(0, 'hello from the runner\n');
    await c.waitFor(() => c.out.includes('hello from the runner'), 'stdin echoed after the run record');
    c.send(0, '');
    assert.equal(await c.closed, 1000);
    assert.deepEqual(last(c), { type: 'exit', code: 0 });
    const ran = supervisor.windows[before];
    assert.deepEqual([ran.container, ran.command], ['vm', ['/.orbit/orbit-win-init', 'ctl', 'run', '--frames']]);
    assert.deepEqual(ran.record, { argv: ['cat'], cwd: 'C:\\work', tty: false });

    // A reattach by offset after the relay lost its socket, as after a handover.
    const slow = opened(await openExec(A, win.spelled, run(['fake-sleep', '1500', '5']), asRunner(r1, s1)));
    await slow.waitFor(() => slow.out.includes('first'), 'the first output');
    const id = String(slow.controls[0].id);
    const offset = slow.offset;
    slow.ws.terminate();
    const again = opened(await openExec(B, win.spelled, [['v', '1'], ['op', 'attach'], ['id', id], ['offset', String(offset)]], asRunner(r1, s1)));
    assert.equal(await again.closed, 1000);
    assert.equal(again.out, 'slept\n', 'the rest of the output, from exactly the offset');
    assert.deepEqual(last(again), { type: 'exit', code: 5 });
    assert.deepEqual(supervisor.windows.at(-1)!.command, ['/.orbit/orbit-win-init', 'ctl', 'attach', '--frames', id, String(offset)]);

    // Copies both ways, with a drive-absolute path in either spelling.
    const tar = Buffer.from('a tar, as far as the relay knows');
    const into = opened(await openExec(B, win.spelled, [['v', '1'], ['op', 'tar-in'], ['path', 'C:/work']], asRunner(r1, s1)));
    into.send(0, tar);
    into.send(0, Buffer.alloc(0));
    assert.equal(await into.closed, 1000);
    assert.deepEqual(last(into), { type: 'exit', code: 0 });
    const outOf = opened(await openExec(B, win.spelled, [['v', '1'], ['op', 'tar-out'], ['path', 'C:/work']], asRunner(r1, s1)));
    assert.equal(await outOf.closed, 1000);
    assert.equal(outOf.out, tar.toString());
    assert.deepEqual(supervisor.windows.slice(-2).map((w) => [w.container, ...w.command]), [
      ['vm', '/.orbit/orbit-win-init', 'ctl', 'tar-in', 'C:/work'], ['vm', '/.orbit/orbit-win-init', 'ctl', 'tar-out', 'C:/work'],
    ]);

    // A screenshot: started, the PNG, exit 0.
    const shot = opened(await openExec(B, win.spelled, [['v', '1'], ['op', 'emu-screenshot']], asRunner(r1, s1)));
    const png: Buffer[] = [];
    shot.ws.on('message', (d) => d[0] === 1 && png.push(d.subarray(1)));
    assert.equal(await shot.closed, 1000);
    assert.deepEqual(shot.controls, [{ type: 'started' }, { type: 'exit', code: 0 }]);
    assert.ok(Buffer.concat(png).equals(WINDOWS_PNG), 'the PNG as PID 1 wrote it');
    assert.deepEqual(supervisor.windows.at(-1)!.command, ['/.orbit/orbit-win-init', 'ctl', 'screenshot']);
    assert.equal(supervisor.windows.at(-1)!.container, 'vm');
  });

  await t.test('screenshot and reset on a Linux sandbox say they need Android or Windows', async () => {
    for (const query of [[['op', 'emu-screenshot']], [['op', 'emu-reset'], ['id', 'b'.repeat(32)]]] as Array<Array<[string, string]>>) {
      const o = await openExec(B, sbx.spelled, [['v', '1'], ...query], asRunner(r1, s1));
      assert.ok(!o.ok);
      assert.deepEqual([o.status, o.body.code, o.body.message], [400, 'SANDBOX_ANDROID_REQUIRED', 'This operation requires an Android, Windows or macOS sandbox.']);
    }
  });

  await t.test('ADB attachment belongs to the opening caller across servers', async () => {
    const device = await runningSandbox();
    await sql.query(`UPDATE managed_sandbox SET kind = 'ANDROID', android_profile = 'api36-phone', pvc_name = null,
      disk_gib = 0, reserved_attachments = 0 WHERE id = $1`, [device.id]);
    const id = 'a'.repeat(32);
    const open: Array<[string, string]> = [['v', '1'], ['op', 'adb'], ['id', id]];
    const resume: Array<[string, string]> = [...open, ['resume', '1'], ['offset', '0']];
    const first = opened(await openExec(A, device.spelled, open, asRunner(r1, s1)));
    await first.waitFor(() => first.controls.length === 1, 'open Android transport');
    for (const identity of [asRunner(r1), asRunner(r2, sOther), asRunner(rb)]) {
      const denied = await openExec(B, device.spelled, resume, identity);
      assert.ok(!denied.ok);
      assert.equal(denied.status, 404);
    }
    const next = opened(await openExec(B, device.spelled, resume, asRunner(r1, s1)));
    await next.waitFor(() => next.controls.length === 1, 'resume Android transport');
    first.ws.terminate();
    await first.closed;
    const row = await rowOf(device.id, 'adb-' + id, r => r.mount_holder === 2);
    assert.equal(row.attached_count, 1);
    next.ws.terminate();
    await next.closed;
    await rowOf(device.id, 'adb-' + id, r => r.attached_count === 0);
  });

  await t.test('3. false exits 1, recorded with its session and id and without its command line', async () => {
    const c = opened(await openExec(B, sbx.spelled, run(['false']), asRunner(r1, s1)));
    assert.equal(await c.closed, 1000);
    assert.equal(c.controls[0].type, 'started');
    assert.deepEqual(last(c), { type: 'exit', code: 1 });
    const runCmd = supervisor.seen[supervisor.seen.length - 1];
    assert.deepEqual(runCmd.slice(0, 6), ['/.orbit/init', 'ctl', 'run', '--frames', '--cwd', '/work'], 'the image working dir by default');
    assert.ok(runCmd.includes('SECRET_IN_IMAGE_ENV=from-the-image'), "the image's environment is sent");
    const row = await rowOf(sbx.id, String(c.controls[0].id), (r) => r.state === 'EXITED');
    assert.equal(row.exit_code, 1);
    assert.equal(row.session_id, s1);
    assert.equal(row.tty, false);
    assert.ok(row.ended_at);
    assert.doesNotMatch(JSON.stringify(row), /"false"|SECRET_IN_IMAGE_ENV|\/\.orbit\/init/, 'no command line in the record');
    const sandbox = (await sql.query(`SELECT last_exec_at FROM managed_sandbox WHERE id = $1`, [sbx.id])).rows[0];
    assert.ok(sandbox.last_exec_at, 'last_exec_at is set');
  });

  await t.test('4. an interactive shell: a login shell under a terminal takes typed commands', async () => {
    const c = opened(await openExec(B, sbx.spelled, [['v', '1'], ['tty', '1'], ['rows', '40'], ['cols', '120']], asRunner(r1, s1)));
    await c.waitFor(() => c.out.includes('# '), 'the prompt');
    const runCmd = supervisor.seen[supervisor.seen.length - 1];
    assert.ok(runCmd.includes('--tty') && runCmd.includes('TERM=xterm-256color'), JSON.stringify(runCmd));
    assert.deepEqual(runCmd.slice(runCmd.indexOf('--') + 1, runCmd.indexOf('--') + 3), ['/bin/sh', '-c'], 'the login shell');
    c.send(3, JSON.stringify({ type: 'resize', rows: 50, cols: 150 }));
    c.send(0, 'echo hello from the shell\r');
    await c.waitFor(() => c.out.includes('hello from the shell\r\n# '), 'the answer');
    c.send(0, 'exit 3\r');
    assert.equal(await c.closed, 1000);
    assert.deepEqual(last(c), { type: 'exit', code: 3 });
  });

  await t.test('5. stdin reaches the command, and its end ends cat with 0', async () => {
    const c = opened(await openExec(A, sbx.spelled, run(['cat']), asRunner(r1, s1)));
    await c.waitFor(() => c.controls.length > 0, 'started');
    c.send(0, 'line one\n');
    c.send(0, Buffer.alloc(70_000, 'x'));
    await c.waitFor(() => c.out.length === 9 + 70_000, 'the echo');
    c.send(0, Buffer.alloc(0));
    assert.equal(await c.closed, 1000);
    assert.deepEqual(last(c), { type: 'exit', code: 0 });
  });

  await t.test('6. at most 8 clients attached per sandbox, across both apiservers', async () => {
    const cap = await runningSandbox();
    const clients: ExecClient[] = [];
    for (let i = 0; i < 8; i++) {
      const c = opened(await openExec(i % 2 ? A : B, cap.spelled, run(['fake-wait']), asRunner(r1, s1)));
      await c.waitFor(() => c.controls.length > 0, `client ${i} started`);
      clients.push(c);
    }
    for (const server of [A, B]) {
      const ninth = await openExec(server, cap.spelled, run(['fake-wait']), asRunner(r1, s1));
      assert.ok(!ninth.ok, 'the 9th attach is refused');
      if (ninth.ok) return;
      assert.equal(ninth.status, 429);
      assert.equal(ninth.body.code, 'SANDBOX_EXEC_TOO_MANY');
      assert.match(String(ninth.body.message), /already has 8 clients attached/);
    }
    // A reattach is an attach: refused too.
    const again = await openExec(A, cap.spelled, [['v', '1'], ['op', 'attach'], ['id', String(clients[0].controls[0].id)], ['offset', '0']], asRunner(r1, s1));
    assert.ok(!again.ok && again.status === 429, 'a reattach past the cap');
    clients[0].ws.close(1000);
    await clients[0].closed;
    let taken: Opened | undefined;
    for (let i = 0; i < 40; i++) {
      taken = await openExec(A, cap.spelled, run(['fake-wait']), asRunner(r1, s1));
      if (taken.ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(taken?.ok, 'one left, so the next is taken');
    clients[0] = (taken as { client: ExecClient }).client;
    // A relay that stopped beating (its apiserver killed) holds nothing.
    await sql.query(`UPDATE managed_sandbox_exec SET heartbeat_at = now() - interval '10 minutes' WHERE sandbox_id = $1 AND command_id = $2`, [cap.id, clients[1].controls[0].id]);
    const past = opened(await openExec(B, cap.spelled, run(['fake-wait']), asRunner(r1, s1)));
    for (const c of [...clients, past]) c.ws.close(1000);
  });

  await t.test('7. a client killed outright: the command is killed with no client, and a reattach says so', async () => {
    const c = opened(await openExec(B, sbx.spelled, run(['fake-wait']), asRunner(r1, s1)));
    await c.waitFor(() => c.controls.length > 0, 'started');
    const id = String(c.controls[0].id);
    c.ws.terminate(); // no close frame: the process holding it is gone
    const cmd = supervisor.commands.get(id)!;
    await c.closed;
    const killedAt = Date.now();
    while (!cmd.end && Date.now() - killedAt < 10_000) await new Promise((r) => setTimeout(r, 50));
    assert.equal(cmd.end?.killed, 'KILLED_UNATTACHED', 'the supervisor killed it once no client was attached');
    const back = opened(await openExec(A, sbx.spelled, [['v', '1'], ['op', 'attach'], ['id', id], ['offset', '0']], asRunner(r1, s1)));
    assert.equal(await back.closed, 1000);
    assert.deepEqual(last(back), { type: 'killed', reason: 'KILLED_UNATTACHED', code: 255, message: 'the command was killed after 10 minutes without a client' });
    // A command killed with no client is recorded by the settle pass, whichever apiserver runs it.
    // The row keeps how the process really ended (SIGKILL); 255 is what the client exits with.
    assert.equal((await rowOf(sbx.id, id, (r) => r.state === 'KILLED_UNATTACHED')).exit_code, 137, 'the reattach recorded it');
    // And a row that no relay saw end: the settle pass reads it from ctl status.
    const quiet = opened(await openExec(B, sbx.spelled, run(['fake-wait']), asRunner(r1, s1)));
    await quiet.waitFor(() => quiet.controls.length > 0, 'started');
    const qid = String(quiet.controls[0].id);
    quiet.ws.terminate();
    await quiet.closed;
    while (!supervisor.commands.get(qid)!.end) await new Promise((r) => setTimeout(r, 50));
    const qrow = (await execRows(sbx.id)).find((r) => r.command_id === qid);
    const commands = new Map<string, SupervisorCommand>([...supervisor.commands.values()].map((x) => [x.id, { id: x.id, state: x.end ? 'ended' : 'running', exit: x.end }]));
    assert.equal(await settleExec(prisma, { id: qrow.id, commandId: qid, attachedCount: qrow.attached_count, heartbeatAt: qrow.heartbeat_at }, commands, new Date()), 'ended');
    const settled = (await execRows(sbx.id)).find((r) => r.command_id === qid);
    assert.equal(settled.state, 'KILLED_UNATTACHED');
  });

  await t.test('8. op=kill kills a running command by its id', async () => {
    const c = opened(await openExec(B, sbx.spelled, run(['fake-wait']), asRunner(r1, s1)));
    await c.waitFor(() => c.controls.length > 0, 'started');
    const id = String(c.controls[0].id);
    const k = opened(await openExec(A, sbx.spelled, [['v', '1'], ['op', 'kill'], ['id', id]], asRunner(r1, s1)));
    assert.equal(await k.closed, 1000);
    assert.deepEqual(k.controls, [{ type: 'kill', processes: 1, left: 0 }, { type: 'exit', code: 0 }]);
    assert.equal(await c.closed, 1000);
    assert.deepEqual(last(c), { type: 'killed', reason: 'KILLED', code: 137, message: 'the command was killed' });
    const unknown = opened(await openExec(A, sbx.spelled, [['v', '1'], ['op', 'kill'], ['id', 'nosuchcommand']], asRunner(r1, s1)));
    await unknown.closed;
    assert.equal(last(unknown).type, 'error');
    assert.match(String(last(unknown).message), /no command/);
  });

  await t.test('9. copies: tar-in then tar-out of the same bytes; a missing path ends with the helper\'s code', async () => {
    const since = new Date();
    const bytes = Buffer.from(`a tar stand-in ${RUN} ${'y'.repeat(5000)}`);
    const up = opened(await openExec(A, sbx.spelled, [['v', '1'], ['op', 'tar-in'], ['path', '/work']], asRunner(r1, s1)));
    up.send(0, bytes.subarray(0, 100));
    up.send(0, bytes.subarray(100));
    up.send(0, Buffer.alloc(0));
    assert.equal(await up.closed, 1000);
    assert.deepEqual(last(up), { type: 'exit', code: 0 });
    assert.deepEqual(supervisor.files.get('/work'), bytes);
    const down = opened(await openExec(B, sbx.spelled, [['v', '1'], ['op', 'tar-out'], ['path', '/work']], asRunner(r1, s1)));
    assert.equal(await down.closed, 1000);
    assert.equal(down.out, bytes.toString());
    assert.deepEqual(last(down), { type: 'exit', code: 0 });
    const missing = opened(await openExec(B, sbx.spelled, [['v', '1'], ['op', 'tar-out'], ['path', '/nowhere']], asRunner(r1, s1)));
    await missing.closed;
    assert.match(missing.out, /no such file/);
    assert.deepEqual(last(missing), { type: 'exit', code: 1 });
    // Each copy is a row, ended just after its client was told.
    let copies: Array<Record<string, unknown>> = [];
    for (let i = 0; i < 100; i++) {
      copies = (await execRows(sbx.id)).filter((r) => r.command_id === null && (r.started_at as Date) >= since);
      if (copies.length === 3 && copies.every((r) => r.state === 'EXITED')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.ok(copies.length === 3 && copies.every((r) => r.state === 'EXITED'), JSON.stringify(copies.map((r) => r.state)));
    assert.deepEqual(copies.map((r) => r.exit_code).sort(), [0, 0, 1]);
  });

  await t.test('10. a handover: A stops mid-command, the client reattaches through B to the exit code', async () => {
    // The command's id reaches its row late, after the client is back: B waits for it.
    await sql.query(`CREATE FUNCTION name_late() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); RETURN NEW; END $$`);
    await sql.query(`CREATE TRIGGER name_late BEFORE UPDATE ON managed_sandbox_exec FOR EACH ROW
      WHEN (OLD.command_id IS NULL AND NEW.command_id IS NOT NULL) EXECUTE FUNCTION name_late()`);
    const c = opened(await openExec(A, sbx.spelled, run(['fake-sleep', '6000', '7']), asRunner(r1, s1)));
    await c.waitFor(() => c.out === 'first\n', 'the first line');
    const id = String(c.controls[0].id);
    const stopping = A.stop();
    assert.equal(await c.closed, 1012, 'a stopping apiserver closes with 1012: reattach');
    assert.ok(!supervisor.commands.get(id)!.end, 'the command runs on');
    const back = opened(await openExec(B, sbx.spelled, [['v', '1'], ['op', 'attach'], ['id', id], ['offset', String(c.offset)]], asRunner(r1, s1)));
    assert.equal(await back.closed, 1000);
    assert.deepEqual(back.controls[0], { type: 'started', id, offset: c.offset });
    assert.equal(back.out, 'slept\n', 'the output from exactly where the client was');
    assert.deepEqual(last(back), { type: 'exit', code: 7 });
    await stopping;
    assert.equal((await rowOf(sbx.id, id, (r) => r.state === 'EXITED')).exit_code, 7);
    assert.match(A.output(), /stopping/i);
    await sql.query(`DROP FUNCTION name_late CASCADE`);
  });

  await t.test('11. a handover with copies in flight: one finishes inside the drain, one past it is told to retry', async () => {
    const C = await startApiserver(url, JWT_SECRET, env);
    servers.push(C);
    const since = new Date();
    // Two copies through C: one that finishes inside COPY_DRAIN_MS (4 s here), one still streaming past it.
    const drained = opened(await openExec(C, sbx.spelled, [['v', '1'], ['op', 'tar-in'], ['path', '/drained']], asRunner(r1, s1)));
    const cut = opened(await openExec(C, sbx.spelled, [['v', '1'], ['op', 'tar-in'], ['path', '/cut']], asRunner(r1, s1)));
    drained.send(0, Buffer.from('drained tar part 1 '));
    cut.send(0, Buffer.from('cut tar part 1 '));
    const stopping = C.stop();
    // The stop does not cut them: both sockets are still open a second in, when a command's socket (test 10) is long closed.
    await new Promise((r) => setTimeout(r, 1_000));
    assert.equal(drained.ws.readyState, 1, 'a copy in flight is drained, not cut at the stop');
    assert.equal(cut.ws.readyState, 1, 'a copy in flight is drained, not cut at the stop');
    // A new exec on the stopping apiserver is refused: 503 while it still takes in what reached it, a refused
    // connection once its listener has closed (graceful-stop.ts, step 1).
    const late = await openExec(C, sbx.spelled, run(['false']), asRunner(r1, s1)).then(
      (o) => (o.ok ? 101 : o.status),
      (e: Error & { code?: string }) => e.code ?? e.message,
    );
    assert.ok(late === 503 || late === 'ECONNREFUSED', `a stopping apiserver takes no new exec, got ${late}`);
    // The first copy ends inside the drain: its exit and a clean close, as if no deploy had happened.
    drained.send(0, Buffer.from('and the rest'));
    drained.send(0, Buffer.alloc(0));
    assert.equal(await drained.closed, 1000);
    assert.deepEqual(last(drained), { type: 'exit', code: 0 });
    assert.deepEqual(supervisor.files.get('/drained'), Buffer.from('drained tar part 1 and the rest'));
    // The second is still streaming when the drain runs out: closed 1012, told to retry the copy.
    assert.equal(await cut.closed, 1012, 'a copy past the drain is told to retry, as before the drain it was cut');
    assert.match(cut.closeReason, /retry the copy/);
    await stopping;
    assert.match(C.output(), /copies are in flight/);
    // The rows say what really happened: the drained copy EXITED, the cut one LOST.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    let rows: any[] = [];
    for (let i = 0; i < 100; i++) {
      rows = (await execRows(sbx.id)).filter((r) => r.command_id === null && (r.started_at as Date) >= since);
      if (rows.length === 2 && rows.every((r) => r.state === 'EXITED' || r.state === 'LOST')) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.deepEqual(rows.map((r) => r.state).sort(), ['EXITED', 'LOST'], JSON.stringify(rows.map((r) => r.state)));
  });
});
