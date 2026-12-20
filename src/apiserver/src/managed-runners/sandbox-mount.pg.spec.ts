/**
 * The worktree mount on the exec relay (sandbox-exec.ts, sandbox-mount-records.ts; docs/sandbox-worktree-mount-plan.md
 * §6.2.3, §6.5, §6.6.3, and row API of §6.11) on three production apiservers — `build/main.js`, the whole AppModule,
 * as child processes on one real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-mount.pg.spec.ts
 *
 * As in sandbox-exec.pg.spec.ts, each server's `pods/exec` reaches a stand-in for the run Pod's supervisor in this
 * process. It plays `ctl mount`, `ctl mount-attach`, `ctl unmount` and the `mounts` of `ctl status` as the relay reads
 * them (sandbox-exec-protocol.ts): a daemon that outlives its `ctl`, one stream at a time, the older stream dropped
 * when a newer attach comes, `end` on an unmount; and every frame it sends is cut in two. Server A is stopped as a
 * deploy stops one (SIGTERM), server C is killed outright, B stays. The settle pass is run from this process, on the
 * same database and supervisor, since an apiserver's own runs once a minute. The real `ctl` and its daemon are the
 * supervisor's own specs and the lab walk.
 *
 *   1. Who mounts: only a session, through its runner. The owner's web login and a runner with no session are refused
 *      403 SANDBOX_MOUNT_NEEDS_SESSION; a bad id or mode 400; another account 404. Nothing reaches the sandbox.
 *   2. A mount: `mounted`, its row (mode, session, one attachment, no command line), every golden fragment through
 *      both real relays byte for byte, the runner's report of unwatched directories, and the mount in both lists.
 *   3. One live mount per sandbox: another session's is refused 409 naming the mount's session; the same session's in
 *      the other mode 409; the same again 409; and the database refuses a second live mount row by itself.
 *   4. Attach only by the mounting session: another session, the owner's path and a runner with no session 403, an
 *      unknown id 404. The mounting session's attach takes the row over: the older relay, on another apiserver or
 *      this one, is told `superseded` and closed 1000, and the mount still counts once.
 *   5. The cap: a mount is one of the 8. With the 8 full and one of them this mount's own attachment, left by an
 *      apiserver that was killed, its reattach succeeds, and the 8 are still 8; when all 8 are other clients the
 *      reattach gets 429, and succeeds once one leaves.
 *   6. Unmount by another session, and by the owner's path: the attached runner is told `unmounted`, 1000; the row
 *      EXITED and gone from the list. An ended mount, no mount and an unknown one are refused; an id is not reused.
 *   7. A deploy: the mounting apiserver stops, the socket closes 1012, the settle pass keeps the live mount (and
 *      clears an attachment a killed apiserver left), and a reattach through another apiserver carries on.
 *   8. Settle: a `dead` mount is detached with `ctl unmount` and ends LOST, an absent one ends LOST, each with its
 *      reason in the list; `pods/exec` lost under a mount closes 1011; a new mount settles a dead one first.
 *   9. An older image (`ctl` exits 2): the refusal's words, 409 SANDBOX_MOUNT_UNSUPPORTED, 1000, and no row.
 *  10. A sandbox that stops under a mount: the client is told SANDBOX_STOPPED with the stop's reason, 1000.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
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
import { loopTicks, resetBackgroundLoopMetrics } from '../common/background-loop-metrics';
import { generateToken, hashPassword, sha256 } from '../common/crypto.util';
import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import type { KubeExec, KubeExecOptions } from './kube-client';
import { SandboxExecService } from './sandbox-exec';
import { unheldExecs } from './sandbox-exec-records';
import { MAX_FRAME } from './sandbox-exec-protocol';
import { SANDBOX_MOUNT_UNSUPPORTED_MESSAGE } from './sandbox-mount-records';

const URL_ = process.env.COORDINATOR_PG_URL;
const RUN = randomUUID().slice(0, 8);
const BUILD = path.resolve(__dirname, '..');
const VECTORS = path.resolve(BUILD, '../../../contracts/sandbox-mount/v1/vectors.json');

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
  pause(): void;
  resume(): void;
  close(code?: number): void;
  terminate(): void;
}

/** The children's sandbox runtime, as in sandbox-exec.pg.spec.ts: the real lifecycle, no worker, `pods/exec` here. */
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

interface FakeMount {
  id: string;
  readOnly: boolean;
  /** `live`: the daemon serves it. `dead`: the mount is there, the daemon is not. */
  state: 'live' | 'dead';
  /** The one `ctl` stream the daemon talks to now. */
  stream: Ws | null;
  /** Every kind-4 payload the daemon got, in order. */
  got: Buffer[];
}
interface FakePod {
  mounts: Map<string, FakeMount>;
  /** Commands running, by id, with how many clients each has. */
  commands: Map<string, { attached: number }>;
  /** A base image from before mounts: its `ctl` does not know the subcommands. */
  olderImage: boolean;
  /**
   * How `ctl mount`'s setup goes, before `mounted`: done (null), refused with these words, or `hold`, waiting on its
   * local binds, as behind a long tree on a slow relay. A held `ctl mount` whose stdin ends tears the mount down.
   */
  setup: null | 'hold' | string;
}

class FakeSupervisor {
  readonly pods = new Map<string, FakePod>();
  readonly seen: Array<{ pod: string; command: string[] }> = [];
  private seq = 0;

  pod(name: string): FakePod {
    let pod = this.pods.get(name);
    if (!pod) this.pods.set(name, (pod = { mounts: new Map(), commands: new Map(), olderImage: false, setup: null }));
    return pod;
  }

  /** What this Pod's `ctl` was run with, the subcommand first. */
  ran(pod: string): string[][] {
    return this.seen.filter((s) => s.pod === pod).map((s) => s.command.slice(2));
  }

  /** The daemon sends one fragment to whoever is attached. */
  say(pod: string, id: string, payload: Buffer): void {
    const m = this.pod(pod).mounts.get(id);
    assert.ok(m?.stream, `mount ${id} has a stream`);
    this.sendFrame(m.stream, frame(4, payload));
    // Never passed on: a daemon has no stdout of its own on this stream.
    this.sendFrame(m.stream, frame(1, Buffer.from('not for the client')));
  }

  /** The `pods/exec` under the mount goes, with no status: the daemon serves on, for a reattach. */
  drop(pod: string, id: string): void {
    const m = this.pod(pod).mounts.get(id)!;
    const stream = m.stream;
    m.stream = null;
    stream?.close(1000);
  }

  /** The daemon dies: the mount stays at its target, dead. */
  kill(pod: string, id: string): void {
    this.pod(pod).mounts.get(id)!.state = 'dead';
    this.drop(pod, id);
  }

  /** The mount is gone altogether, as past the reattach limit. */
  forget(pod: string, id: string): void {
    this.drop(pod, id);
    this.pod(pod).mounts.delete(id);
  }

  /** One `pods/exec`: `ws` is the relay's side, as the kubelet would carry it. */
  serve(podName: string, command: string[], ws: Ws): void {
    this.seen.push({ pod: podName, command });
    const pod = this.pod(podName);
    const say = (kind: number, payload: Buffer) => ws.readyState === 1 && ws.send(Buffer.concat([Buffer.from([kind]), payload]));
    const exit = (code: number, stream: Ws = ws) => {
      if (stream.readyState === 1) stream.send(Buffer.concat([Buffer.from([3]), Buffer.from(JSON.stringify({ code }))]));
      stream.close(1000);
    };
    assert.equal(command[0], '/.orbit/init');
    assert.equal(command[1], 'ctl');
    const op = command[2];
    if (op === 'status') {
      const commands = [...pod.commands].map(([id, c]) => ({ id, state: 'running', attached: c.attached, exit: null }));
      const mounts = [...pod.mounts.values()].map((m) => ({ id: m.id, state: m.state, mode: m.readOnly ? 'read-only' : 'read-write', attached: m.stream !== null }));
      say(1, Buffer.from(JSON.stringify({ state: 'confined', commandsRunning: commands.length, commands, ...(pod.olderImage ? {} : { mounts }) })));
      return exit(0);
    }
    if (op === 'run') {
      // Another client of the sandbox: a command that runs until its client leaves.
      assert.equal(command[3], '--frames');
      const id = `cmd${++this.seq}${RUN}`;
      const c = { attached: 1 };
      pod.commands.set(id, c);
      this.sendFrame(ws, control({ started: { id, offset: 0 } }));
      ws.on('message', (d) => d[0] === 255 && ws.close(1000));
      ws.on('close', () => void (c.attached = 0));
      return;
    }
    assert.ok(op === 'mount' || op === 'mount-attach' || op === 'unmount', `ctl ${op}`);
    const id = command[3];
    if (pod.olderImage) {
      say(2, Buffer.from(`orbit-sandbox-init: unknown ctl command "${op}"\n`));
      return exit(2);
    }
    if (op === 'unmount') {
      assert.equal(command.length, 4, 'ctl unmount <id>');
      const m = pod.mounts.get(id);
      if (!m) {
        say(2, Buffer.from(`orbit-sandbox-init: no mount "${id}" in this sandbox\n`));
        return exit(125);
      }
      pod.mounts.delete(id);
      if (m.stream) {
        this.sendFrame(m.stream, control({ end: { reason: 'unmounted' } }));
        exit(0, m.stream);
      }
      return exit(0);
    }
    let m: FakeMount | undefined;
    if (op === 'mount') {
      assert.deepEqual(command.slice(4).filter((w) => w !== '--read-only'), [], 'ctl mount <id> [--read-only]');
      const there = [...pod.mounts.values()][0];
      if (there) {
        this.sendFrame(ws, control({ error: `this sandbox already has mount ${there.id}` }));
        return exit(125);
      }
      if (pod.setup !== null && pod.setup !== 'hold') {
        this.sendFrame(ws, control({ error: pod.setup }));
        return exit(125);
      }
      m = { id, readOnly: command.includes('--read-only'), state: 'live', stream: null, got: [] };
      pod.mounts.set(id, m);
      if (pod.setup === 'hold') {
        // The end of its stdin, with the binds unfinished: the daemon killed, the mount detached, its record gone.
        m.stream = ws;
        const held = m;
        const teardown = () => {
          if (pod.mounts.get(id) === held) pod.mounts.delete(id);
        };
        ws.on('message', (d) => {
          if (d[0] !== 255) return;
          teardown();
          exit(255);
        });
        ws.on('close', teardown);
        return;
      }
    } else {
      assert.equal(command.length, 4, 'ctl mount-attach <id>');
      m = pod.mounts.get(id);
      if (!m || m.state === 'dead') {
        // As `ctl mount-attach` answers when no daemon listens for the id, or no record names it.
        this.sendFrame(ws, control({ end: { reason: 'lost', message: 'the mount is gone' } }));
        return exit(0);
      }
    }
    const mount = m;
    // One stream at a time (§6.5): the daemon drops the one it had.
    const older = mount.stream;
    mount.stream = ws;
    older?.close(1000);
    this.sendFrame(ws, control({ mounted: { id, mode: mount.readOnly ? 'read-only' : 'read-write', ...(op === 'mount-attach' ? { reattached: true } : {}) } }));
    let pending = Buffer.alloc(0);
    const gone = () => {
      if (mount.stream === ws) mount.stream = null;
    };
    ws.on('message', (d) => {
      if (d[0] === 255) {
        // The client left: `ctl` goes, the daemon keeps the mount.
        gone();
        ws.close(1000);
        return;
      }
      if (d[0] !== 0) return;
      pending = Buffer.concat([pending, d.subarray(1)]);
      while (pending.length >= 5 && pending.length >= 5 + pending.readUInt32BE(1)) {
        const n = pending.readUInt32BE(1);
        assert.equal(pending[0], 4, 'a mount stream carries kind 4 only');
        mount.got.push(Buffer.from(pending.subarray(5, 5 + n)));
        pending = pending.subarray(5 + n);
      }
    });
    ws.on('close', gone);
  }

  /** A frame in two messages, cut where it falls, as a pipe may deliver it. */
  private sendFrame(ws: Ws, bytes: Buffer): void {
    if (ws.readyState !== 1) return;
    const cut = Math.max(1, Math.floor(bytes.length / 2));
    ws.send(Buffer.concat([Buffer.from([1]), bytes.subarray(0, cut)]));
    ws.send(Buffer.concat([Buffer.from([1]), bytes.subarray(cut)]));
  }
}

// ── a client of the exec route, as the runner will be ──────────────────────────────────────────────────────────────

interface ExecClient {
  ws: Ws;
  /** Kind-4 payloads, in order. */
  mount: Buffer[];
  /** Every kind that came, in order. */
  kinds: number[];
  controls: Array<Record<string, unknown>>;
  closed: Promise<number>;
  waitFor(pred: () => boolean, what: string, ms?: number): Promise<void>;
  send(kind: number, payload: Buffer | string): void;
}
type Opened = { ok: true; client: ExecClient } | { ok: false; status: number; body: Record<string, unknown> };

const clientSockets = new Set<Ws>();

function openExec(server: Apiserver, sandbox: string, query: Array<[string, string]>, headers: Record<string, string> = {}): Promise<Opened> {
  const q = new URLSearchParams([['v', '1'], ...query]);
  return new Promise((resolve, reject) => {
    const ws = new WS(`ws://127.0.0.1:${server.port}/api/sandboxes/${sandbox}/exec?${q}`, { headers });
    clientSockets.add(ws);
    const client: ExecClient = {
      ws,
      mount: [],
      kinds: [],
      controls: [],
      closed: (() => {
        const closed = new Promise<number>((r, j) => {
          ws.on('close', (code) => r(code));
          setTimeout(() => j(new Error(`the socket did not close within 30 s; controls=${JSON.stringify(client.controls)}`)), 30_000).unref();
        });
        closed.catch(() => undefined); // awaited where a case needs it
        return closed;
      })(),
      async waitFor(pred, what, ms = 15_000) {
        const deadline = Date.now() + ms;
        while (!pred()) {
          if (Date.now() > deadline) assert.fail(`${what}: waited ${ms} ms; controls=${JSON.stringify(client.controls)} mount=${client.mount.length}`);
          await new Promise((r) => setTimeout(r, 25));
        }
      },
      send(kind, payload) {
        ws.send(Buffer.concat([Buffer.from([kind]), Buffer.isBuffer(payload) ? payload : Buffer.from(payload)]));
      },
    };
    ws.on('message', (d) => {
      client.kinds.push(d[0]);
      if (d[0] === 4) client.mount.push(Buffer.from(d.subarray(1)));
      else if (d[0] === 3) client.controls.push(JSON.parse(d.subarray(1).toString()) as Record<string, unknown>);
    });
    ws.on('open', () => resolve({ ok: true, client }));
    ws.on('unexpected-response', (_req, res) => {
      let body = '';
      res.on('data', (c: Buffer) => (body += c.toString()));
      res.on('end', () => {
        let parsed: Record<string, unknown>;
        try {
          parsed = JSON.parse(body) as Record<string, unknown>;
        } catch {
          parsed = { message: body };
        }
        resolve({ ok: false, status: res.statusCode ?? 0, body: parsed });
      });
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
const refusal = (o: Opened, status: number, code: string, says?: RegExp): Record<string, unknown> => {
  if (o.ok) {
    o.client.ws.terminate();
    assert.fail(`taken, where ${status} ${code} was due`);
  }
  assert.equal(o.status, status, JSON.stringify(o.body));
  assert.equal(o.body.code, code, JSON.stringify(o.body));
  if (says) assert.match(String(o.body.message), says);
  return o.body;
};
const last = (c: ExecClient) => c.controls[c.controls.length - 1];
const mountId = () => randomUUID().replace(/-/g, '');

/** Every kind-4 payload of the golden vectors: a message's own fragments, or its one fragment with no MORE. */
function goldenFragments(): Buffer[] {
  const vectors = JSON.parse(readFileSync(VECTORS, 'utf8')) as { messages: Array<{ wire: string; fragments?: string[] }> };
  const fragments = vectors.messages.flatMap((m) =>
    m.fragments ? m.fragments.map((f) => Buffer.from(f, 'base64')) : [Buffer.concat([Buffer.from([0]), Buffer.from(m.wire, 'base64')])],
  );
  assert.ok(fragments.some((f) => f.length === MAX_FRAME), 'a full fragment is among them');
  return fragments;
}

test('the worktree mount on the exec relay: who, one per sandbox, takeover, the cap, unmount, a deploy, settle, an older image', {
  skip: !URL_, concurrency: 1, timeout: 900_000,
}, async (t) => {
  const url = URL_!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const prisma: PrismaClient = prismaClientFor(url);
  const supervisor = new FakeSupervisor();
  const sockets = new Set<Ws>();
  const servers: Apiserver[] = [];
  const bridge = http.createServer((_req, res) => res.writeHead(404).end());
  const wss = new WS.WebSocketServer({ noServer: true });
  bridge.on('upgrade', (req, socket, head) => {
    const u = new URL(req.url ?? '/', 'http://bridge');
    wss.handleUpgrade(req, socket as Duplex, head, (ws) => {
      sockets.add(ws);
      supervisor.serve(u.searchParams.get('pod') ?? '', u.searchParams.getAll('command'), ws);
    });
  });
  await new Promise<void>((r) => bridge.listen(0, '127.0.0.1', () => r()));
  const bridgeUrl = `ws://127.0.0.1:${(bridge.address() as AddressInfo).port}`;
  t.after(async () => {
    for (const ws of [...sockets, ...clientSockets]) ws.terminate();
    for (const server of servers) await server.stop();
    for (const ws of sockets) ws.terminate();
    bridge.closeAllConnections();
    bridge.close();
    await prisma.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  const scratch = path.join(tmpdir(), `sandbox-mount-${RUN}`);
  mkdirSync(scratch, { recursive: true });
  const preload = path.join(scratch, 'preload.cjs');
  writeFileSync(preload, PRELOAD);

  const account = async (name: string) => {
    const user = { id: randomUUID(), email: `${name}-${RUN}@sandbox-mount.invalid`, password: `pw-${name}-${RUN}` };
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
  const rb = await runner(b.id, 'b');
  const session = async (ownerId: string, runnerId: string, title: string) =>
    (await prisma.session.create({
      data: {
        ownerId, creatorId: ownerId, assignedRunnerId: runnerId, provider: 'claude', engine: 'claude', model: 'claude-opus-5-5',
        title, prompt: 'p', turnState: null, dispatchOrigin: SessionDispatchOrigin.USER, permissionMode: 'auto',
      },
      select: { id: true },
    })).id;
  const s1 = await session(a.id, r1.id, `Build the importer ${RUN}`);
  const s2 = await session(a.id, r1.id, `Review the importer ${RUN}`);

  const JWT_SECRET = `sandbox-mount-${randomUUID()}`;
  const env = { NODE_OPTIONS: `--require ${preload}`, SPEC_BUILD_DIR: BUILD, SPEC_BRIDGE: bridgeUrl };
  const [A, B, C] = await Promise.all([startApiserver(url, JWT_SECRET, env), startApiserver(url, JWT_SECRET, env), startApiserver(url, JWT_SECRET, env)]);
  servers.push(A, B, C);

  const login = async (user: { email: string; password: string }) => {
    const reply = await call(B, 'POST', '/api/auth/login', undefined, { email: user.email, password: user.password });
    assert.equal(reply.status, 201, reply.text);
    return reply.json.accessToken as string;
  };
  const ownerA = await login(a);

  /** A sandbox of A's, RUNNING with a run Pod, as the worker leaves one. */
  const runningSandbox = async () => {
    const reply = await call(B, 'POST', '/api/runner/sandboxes', r1.token, { purpose: 'Mount the worktree' }, { 'x-orbit-session-id': uuidToBase62(s1) });
    assert.equal(reply.status, 202, reply.text);
    const id = toUuid(reply.json.id as string);
    const pod = `sandbox-${id}-run`;
    await sql.query(
      `UPDATE managed_sandbox SET state = 'RUNNING', has_run = true, pod_name = $2, run_started_at = now(), stops_at = now() + interval '2 hours',
         reserved_pods = 0, reserved_disk_gib = 0, image_env = '[]'::jsonb, image_working_dir = '/work' WHERE id = $1`,
      [id, pod],
    );
    return { id, spelled: uuidToBase62(id), pod };
  };
  const as = (sessionId?: string, r: { token: string } = r1) => ({ authorization: `Bearer ${r.token}`, ...(sessionId ? { 'x-orbit-session-id': uuidToBase62(sessionId) } : {}) });
  const byLogin: [string, string] = ['access_token', ownerA];
  const mountQ = (id: string, mode?: string): Array<[string, string]> => [['op', 'mount'], ['id', id], ...(mode ? [['mode', mode] as [string, string]] : [])];
  const attachQ = (id: string): Array<[string, string]> => [['op', 'mount-attach'], ['id', id]];
  const unmountQ = (id?: string): Array<[string, string]> => [['op', 'unmount'], ...(id ? [['id', id] as [string, string]] : [])];
  const runQ: Array<[string, string]> = [['argv', 'fake-wait']];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const mountRow = async (id: string): Promise<any> => (await sql.query(`SELECT * FROM managed_sandbox_exec WHERE command_id = $1`, [id])).rows[0];
  /** The mount's row, once `pred` holds of it: a relay writes it just after it tells its client. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const rowOf = async (id: string, pred: (row: any) => boolean, what: string) => {
    for (let i = 0; ; i++) {
      const row = await mountRow(id);
      if (row && pred(row)) return row;
      if (i > 200) assert.fail(`the row of mount ${id} never showed ${what}: ${JSON.stringify(row)}`);
      await new Promise((r) => setTimeout(r, 50));
    }
  };
  const mounted = async (server: Apiserver, sandbox: { spelled: string }, query: Array<[string, string]>, sessionId: string) => {
    const c = opened(await openExec(server, sandbox.spelled, query, as(sessionId)));
    await c.waitFor(() => c.controls.length > 0, 'the first word of the mount');
    assert.equal(c.controls[0].type, 'mounted', JSON.stringify(c.controls));
    return c;
  };
  /** The sandbox's row in the session's list, and in the owner's. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const listed = async (sandbox: { spelled: string }): Promise<{ agent: any; owner: any }> => {
    const agent = await call(B, 'GET', '/api/runner/sandboxes', r1.token, undefined, { 'x-orbit-session-id': uuidToBase62(s1) });
    assert.equal(agent.status, 200, agent.text);
    const owner = await call(B, 'GET', '/api/sandboxes', ownerA);
    assert.equal(owner.status, 200, owner.text);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const find = (body: any) => (Array.isArray(body) ? body : body.sandboxes).find((row: { id: string }) => row.id === sandbox.spelled);
    return { agent: find(agent.json), owner: find(owner.json) };
  };

  /** The settle pass of an apiserver, run from here against the same database and the same supervisor. */
  const directExec = (pod: string, o: KubeExecOptions): Promise<KubeExec> =>
    new Promise((resolve, reject) => {
      const u = new URL(`${bridgeUrl}/exec`);
      u.searchParams.set('pod', pod);
      for (const c of o.command) u.searchParams.append('command', c);
      const ws = new WS(u.toString());
      clientSockets.add(ws);
      let status: { code: number } | null = null;
      let settle!: { res: (v: { exitCode: number }) => void; rej: (e: Error) => void };
      const done = new Promise<{ exitCode: number }>((res, rej) => (settle = { res, rej }));
      done.catch(() => undefined);
      ws.on('open', () => resolve({ write: async () => undefined, closeStdin: () => undefined, resize: () => undefined, pause: () => undefined, resume: () => undefined, close: () => ws.close(1000), done }));
      ws.on('message', (d) => {
        if (d[0] === 1) o.onStdout?.(d.subarray(1));
        else if (d[0] === 3) status = JSON.parse(d.subarray(1).toString()) as { code: number };
      });
      ws.on('error', reject);
      ws.on('close', () => (status ? settle.res({ exitCode: status.code }) : settle.rej(new Error('the stream ended with no status'))));
    });

  const sbx = await runningSandbox();
  const deploymentId = (await sql.query(`SELECT deployment_id FROM managed_sandbox WHERE id = $1`, [sbx.id])).rows[0].deployment_id as string;
  const settler = new SandboxExecService(null as never, prisma as never, null as never, null as never, { enabled: true, lifecycle: { deploymentId, kube: { exec: directExec }, sandbox: {} } } as never);
  const m1 = mountId();
  let held!: ExecClient;

  await t.test('1. only a session mounts: the owner\'s path and a runner with no session are refused, and nothing runs', async () => {
    const needs = /Only a session mounts its worktree in a sandbox, through the runner that hosts it\. Your own terminal has no session, so it cannot mount\./;
    refusal(await openExec(B, sbx.spelled, [...mountQ(m1), byLogin]), 403, 'SANDBOX_MOUNT_NEEDS_SESSION', needs);
    refusal(await openExec(B, sbx.spelled, mountQ(m1), as()), 403, 'SANDBOX_MOUNT_NEEDS_SESSION', needs);
    refusal(await openExec(B, sbx.spelled, mountQ('not-an-id'), as(s1)), 400, 'SANDBOX_EXEC_BAD_REQUEST', /32 lowercase hexadecimal digits/);
    refusal(await openExec(B, sbx.spelled, mountQ(m1, 'rw'), as(s1)), 400, 'SANDBOX_EXEC_BAD_REQUEST', /mode is read-write or read-only/);
    const stranger = await openExec(B, sbx.spelled, mountQ(m1), as(undefined, rb));
    assert.ok(!stranger.ok && stranger.status === 404, "another account's runner");
    assert.deepEqual(supervisor.ran(sbx.pod), [], 'nothing ran in the sandbox');
    assert.equal(await mountRow(m1), undefined, 'and nothing was recorded');
    assert.equal((await listed(sbx)).agent.mount, undefined, 'a sandbox with no mount lists none');
  });

  await t.test('2. a mount: mounted, its row, every golden fragment both ways through the relay, the report and the lists', async () => {
    held = await mounted(B, sbx, mountQ(m1), s1);
    assert.deepEqual(held.controls[0], { id: m1, mode: 'read-write', type: 'mounted' });
    assert.deepEqual(supervisor.ran(sbx.pod), [['mount', m1]]);
    const row = await rowOf(m1, (r) => r.attached_count === 1, 'its attachment');
    assert.equal(row.mount_mode, 'READ_WRITE');
    assert.equal(row.state, 'RUNNING');
    assert.equal(row.session_id, s1);
    assert.equal(row.sandbox_id, sbx.id);
    assert.equal(row.mount_holder, 1);
    assert.equal(row.tty, false);
    assert.ok(row.heartbeat_at && row.started_at);

    const fragments = goldenFragments();
    const daemon = supervisor.pod(sbx.pod).mounts.get(m1)!;
    for (const f of fragments) held.send(4, f);
    await held.waitFor(() => daemon.got.length >= fragments.length, "the runner's fragments at the daemon", 30_000);
    assert.equal(daemon.got.length, fragments.length);
    daemon.got.forEach((g, i) => assert.ok(g.equals(fragments[i]), `to the sandbox: fragment ${i} (${fragments[i].length} bytes) as it was sent`));
    for (const f of fragments) supervisor.say(sbx.pod, m1, f);
    await held.waitFor(() => held.mount.length >= fragments.length, "the daemon's fragments at the runner", 30_000);
    assert.equal(held.mount.length, fragments.length);
    held.mount.forEach((g, i) => assert.ok(g.equals(fragments[i]), `to the runner: fragment ${i} (${fragments[i].length} bytes) as it was sent`));
    assert.deepEqual([...new Set(held.kinds)].sort(), [3, 4], 'kind 4 and control, nothing else');

    held.send(3, JSON.stringify({ type: 'mount-report', unwatched: 3 }));
    await rowOf(m1, (r) => r.mount_unwatched === 3, 'the unwatched count');
    const { agent, owner } = await listed(sbx);
    const since = (row.started_at as Date).toISOString();
    for (const [who, mount] of [['the session', agent.mount], ['the owner', owner.mount]] as const) {
      assert.deepEqual(
        { ...mount, sessionPublicId: undefined },
        { mountId: m1, sessionId: uuidToBase62(s1), sessionPublicId: undefined, mode: 'read-write', since, state: 'RUNNING', attached: true, unwatched: 3, memory: null, endedAt: null, endReason: null },
        `${who}'s list`,
      );
    }
  });

  await t.test('3. one live mount per sandbox: another session, the other mode and the same again are refused, and so does the database', async () => {
    const other = refusal(await openExec(A, sbx.spelled, mountQ(mountId()), as(s2)), 409, 'SANDBOX_MOUNT_EXISTS');
    assert.equal(
      other.message,
      `This sandbox already has a read-write mount, made by another session, "Build the importer ${RUN}" (${uuidToBase62(s1)}). A sandbox takes one mount at a time: unmount it first, or use another sandbox.`,
    );
    assert.equal(other.mountId, m1);
    assert.equal(other.mode, 'read-write');
    assert.equal(other.sessionId, uuidToBase62(s1));
    const otherMode = refusal(await openExec(B, sbx.spelled, mountQ(mountId(), 'read-only'), as(s1)), 409, 'SANDBOX_MOUNT_EXISTS');
    assert.equal(otherMode.message, 'This session already has this sandbox mounted read-write. Unmount it first to mount it read-only.');
    const again = refusal(await openExec(A, sbx.spelled, mountQ(mountId()), as(s1)), 409, 'SANDBOX_MOUNT_EXISTS');
    assert.equal(again.message, `This session already has this sandbox mounted read-write, as mount ${m1}. Reattach to it, or unmount it first.`);
    assert.deepEqual(supervisor.ran(sbx.pod), [['mount', m1]], 'none of them reached the sandbox');
    // The rule is the database's too: a second live mount row of one sandbox is not one it takes.
    await assert.rejects(
      sql.query(`INSERT INTO managed_sandbox_exec (id, sandbox_id, session_id, command_id, mount_mode, started_at) VALUES ($1, $2, $3, $4, 'READ_ONLY', now())`, [randomUUID(), sbx.id, s2, mountId()]),
      (error: { code?: string; constraint?: string }) => error.code === '23505' && error.constraint === 'managed_sandbox_exec_live_mount_key',
    );
    // A command's row, and an ended mount's, are no live mount.
    await sql.query(`INSERT INTO managed_sandbox_exec (id, sandbox_id, session_id, command_id, mount_mode, state, ended_at, started_at) VALUES ($1, $2, $3, $4, 'READ_ONLY', 'EXITED', now(), now() - interval '1 hour')`, [randomUUID(), sbx.id, s2, mountId()]);
  });

  await t.test('4. attach only by the mounting session; its attach takes the row over and the older relay is told so', async () => {
    refusal(await openExec(A, sbx.spelled, attachQ(m1), as(s2)), 403, 'SANDBOX_MOUNT_NOT_YOURS', /Only the session that made a mount attaches to it\./);
    refusal(await openExec(A, sbx.spelled, [...attachQ(m1), byLogin]), 403, 'SANDBOX_MOUNT_NOT_YOURS');
    refusal(await openExec(A, sbx.spelled, attachQ(m1), as()), 403, 'SANDBOX_MOUNT_NOT_YOURS');
    refusal(await openExec(A, sbx.spelled, attachQ(mountId()), as(s1)), 404, 'SANDBOX_MOUNT_UNKNOWN');
    assert.deepEqual(supervisor.ran(sbx.pod), [['mount', m1]], 'none of them reached the sandbox');
    assert.equal((await mountRow(m1)).mount_holder, 1, 'nor took the row');

    // Through another apiserver, while the first relay still holds the mount.
    const second = await mounted(A, sbx, attachQ(m1), s1);
    assert.deepEqual(second.controls[0], { id: m1, mode: 'read-write', reattached: true, type: 'mounted' });
    assert.equal(await held.closed, 1000, 'the relay it replaced closes, with nothing to reattach to');
    assert.deepEqual(last(held), { type: 'end', reason: 'superseded', message: 'A newer attach took this mount over.' });
    let row = await rowOf(m1, (r) => r.mount_holder === 2, 'the second holder');
    // Through the same apiserver: the relay it replaces closes at once.
    const third = await mounted(A, sbx, attachQ(m1), s1);
    assert.equal(await second.closed, 1000);
    assert.deepEqual(last(second), { type: 'end', reason: 'superseded', message: 'A newer attach took this mount over.' });
    // The relays that were replaced took nothing with them: the mount is held, once.
    await new Promise((r) => setTimeout(r, 300));
    row = await mountRow(m1);
    assert.deepEqual([row.state, row.mount_holder, row.attached_count], ['RUNNING', 3, 1]);
    assert.equal(supervisor.pod(sbx.pod).mounts.get(m1)!.state, 'live');
    const probe = Buffer.from([0, 9, 9, 9]);
    third.send(4, probe);
    supervisor.say(sbx.pod, m1, probe);
    await third.waitFor(() => third.mount.length === 1, 'a fragment through the newest attach');
    assert.ok(third.mount[0].equals(probe));
    held = third;
  });

  await t.test('5. the cap: a mount is one of the 8; its own stale attachment does not refuse its reattach, 8 other clients do', async () => {
    const cap = await runningSandbox();
    const m = mountId();
    await mounted(C, cap, mountQ(m), s1);
    const others: ExecClient[] = [];
    for (let i = 0; i < 7; i++) {
      const c = opened(await openExec(i % 2 ? A : B, cap.spelled, runQ, as(s1)));
      await c.waitFor(() => c.controls.length > 0, `client ${i} started`);
      others.push(c);
    }
    for (const server of [A, B]) refusal(await openExec(server, cap.spelled, runQ, as(s1)), 429, 'SANDBOX_EXEC_TOO_MANY', /already has 8 clients attached/);

    // The apiserver that held the mount is killed: its attachment stays on the row, beating no more.
    const exited = new Promise<void>((r) => C.child.once('exit', () => r()));
    C.child.kill('SIGKILL');
    await exited;
    const left = await mountRow(m);
    assert.deepEqual([left.state, left.attached_count, left.mount_holder], ['RUNNING', 1, 1], "the killed apiserver's attachment is still on the row");
    refusal(await openExec(B, cap.spelled, runQ, as(s1)), 429, 'SANDBOX_EXEC_TOO_MANY');
    // With the 8 full, the mount's reattach is taken: the attachment it replaces is its own.
    const back = await mounted(B, cap, attachQ(m), s1);
    const taken = await rowOf(m, (r) => r.mount_holder === 2, 'the reattach');
    assert.equal(taken.attached_count, 1, 'once');
    refusal(await openExec(A, cap.spelled, runQ, as(s1)), 429, 'SANDBOX_EXEC_TOO_MANY', /already has 8 clients attached/);

    // The runner leaves, and an eighth other client takes its place: now the reattach has no room.
    back.ws.close(1000);
    await back.closed;
    await rowOf(m, (r) => r.attached_count === 0, 'no attachment');
    const eighth = opened(await openExec(A, cap.spelled, runQ, as(s1)));
    await eighth.waitFor(() => eighth.controls.length > 0, 'the eighth other client');
    refusal(await openExec(B, cap.spelled, attachQ(m), as(s1)), 429, 'SANDBOX_EXEC_TOO_MANY', /already has 8 clients attached/);
    const refused = await mountRow(m);
    assert.deepEqual([refused.state, refused.attached_count, refused.mount_holder], ['RUNNING', 0, 2], 'a refused reattach takes nothing');
    eighth.ws.close(1000);
    await eighth.closed;
    let again: Opened | undefined;
    for (let i = 0; i < 40; i++) {
      again = await openExec(B, cap.spelled, attachQ(m), as(s1));
      if (again.ok) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(again?.ok, 'one left, so the reattach is taken');
    for (const c of [...others, (again as { client: ExecClient }).client]) c.ws.close(1000);
  });

  await t.test('6. unmount: by another session and by the owner; the attached runner is told, the row ends EXITED', async () => {
    const un = opened(await openExec(B, sbx.spelled, unmountQ(m1), as(s2)));
    assert.equal(await un.closed, 1000);
    assert.deepEqual(un.controls, [{ type: 'unmounted', id: m1 }, { type: 'exit', code: 0 }]);
    assert.equal(await held.closed, 1000, "the mounting runner's socket");
    assert.deepEqual(last(held), { type: 'end', reason: 'unmounted' });
    const row = await rowOf(m1, (r) => r.state === 'EXITED', 'its end');
    assert.ok(row.ended_at);
    assert.equal(row.attached_count, 0);
    assert.equal(row.mount_end_reason, null);
    assert.deepEqual(supervisor.ran(sbx.pod).at(-1), ['unmount', m1]);
    assert.equal((await listed(sbx)).agent.mount, undefined, 'an unmounted mount is not listed');

    refusal(await openExec(B, sbx.spelled, unmountQ(m1), as(s1)), 409, 'SANDBOX_MOUNT_ENDED', new RegExp(`Mount ${m1} has already ended\\.`));
    refusal(await openExec(B, sbx.spelled, unmountQ(), as(s1)), 409, 'SANDBOX_NOT_MOUNTED', /This sandbox has no mount\./);
    refusal(await openExec(B, sbx.spelled, unmountQ(mountId()), as(s1)), 404, 'SANDBOX_MOUNT_UNKNOWN');
    refusal(await openExec(B, sbx.spelled, attachQ(m1), as(s1)), 409, 'SANDBOX_MOUNT_ENDED');
    refusal(await openExec(B, sbx.spelled, mountQ(m1), as(s1)), 409, 'SANDBOX_MOUNT_ID_USED', /Mount with a new id\./);

    // The next mount is another session's, read-only; the owner unmounts it from their own terminal, naming no id.
    const m = mountId();
    const ro = await mounted(A, sbx, mountQ(m, 'read-only'), s2);
    assert.deepEqual(ro.controls[0], { id: m, mode: 'read-only', type: 'mounted' });
    assert.deepEqual(supervisor.ran(sbx.pod).at(-1), ['mount', m, '--read-only']);
    assert.equal((await mountRow(m)).mount_mode, 'READ_ONLY');
    const wanted = refusal(await openExec(B, sbx.spelled, mountQ(mountId()), as(s1)), 409, 'SANDBOX_MOUNT_EXISTS');
    assert.match(String(wanted.message), new RegExp(`already has a read-only mount, made by another session, "Review the importer ${RUN}" \\(${uuidToBase62(s2)}\\)`));
    const owner = opened(await openExec(B, sbx.spelled, [...unmountQ(), byLogin]));
    assert.equal(await owner.closed, 1000);
    assert.deepEqual(owner.controls, [{ type: 'unmounted', id: m }, { type: 'exit', code: 0 }]);
    assert.equal(await ro.closed, 1000);
    assert.deepEqual(last(ro), { type: 'end', reason: 'unmounted' });
    await rowOf(m, (r) => r.state === 'EXITED', 'its end');
  });

  const dep = await runningSandbox();
  const m4 = mountId();
  let carried!: ExecClient;

  await t.test('7. a deploy: 1012, the settle pass keeps the live mount, and a reattach through another apiserver carries on', async () => {
    const c = await mounted(A, dep, mountQ(m4), s1);
    const daemon = supervisor.pod(dep.pod).mounts.get(m4)!;
    c.send(4, Buffer.from([0, 1]));
    await c.waitFor(() => daemon.got.length === 1, 'a fragment before the deploy');
    const stopping = A.stop();
    assert.equal(await c.closed, 1012, 'a stopping apiserver closes with 1012: reattach');
    await rowOf(m4, (r) => r.attached_count === 0, 'the stopped relay let go');
    assert.equal(daemon.state, 'live', 'the daemon serves on');
    assert.equal((await listed(dep)).agent.mount.attached, false, 'listed as a mount with no runner connected');

    const unheld = (await unheldExecs(prisma, deploymentId, new Date())).length;
    assert.ok(unheld > 0, 'the mount no relay holds is one the settle pass reads');
    resetBackgroundLoopMetrics();
    await settler.settle();
    const ticked = loopTicks('sandbox_exec_settle');
    assert.deepEqual([ticked.count, ticked.items, ticked.failed], [1, unheld, 0], 'one timed tick that did not fail, its items the rows it read');
    let row = await mountRow(m4);
    assert.deepEqual([row.state, row.attached_count, row.ended_at], ['RUNNING', 0, null], 'a live mount is not given up');
    // An apiserver killed in the deploy leaves its attachment on the row; once it has stopped beating, settle clears it.
    await sql.query(`UPDATE managed_sandbox_exec SET attached_count = 1, heartbeat_at = now() - interval '10 minutes' WHERE command_id = $1`, [m4]);
    await settler.settle();
    row = await mountRow(m4);
    assert.deepEqual([row.state, row.attached_count, row.ended_at], ['RUNNING', 0, null], 'the stale attachment is cleared, the mount kept');
    assert.ok(!supervisor.ran(dep.pod).some((w) => w[0] === 'unmount'), 'and nothing was unmounted');

    carried = await mounted(B, dep, attachQ(m4), s1);
    carried.send(4, Buffer.from([0, 2]));
    supervisor.say(dep.pod, m4, Buffer.from([0, 3]));
    await carried.waitFor(() => daemon.got.length === 2 && carried.mount.length === 1, 'fragments after the deploy');
    assert.ok(daemon.got[1].equals(Buffer.from([0, 2])) && carried.mount[0].equals(Buffer.from([0, 3])));
    assert.equal((await listed(dep)).agent.mount.attached, true);
    await stopping;
    assert.match(A.output(), /stopping/i);
  });

  await t.test('8. settle: a dead mount is detached and ends LOST, an absent one ends LOST; a new mount settles a dead one first', async () => {
    // The daemon dies under an attached runner: its pods/exec goes with no word, and the runner is told to reattach.
    supervisor.kill(dep.pod, m4);
    assert.equal(await carried.closed, 1011, 'pods/exec lost: reattach');
    assert.match(String(last(carried).message), /^connection to the sandbox lost; reattach to the mount \(/);
    await rowOf(m4, (r) => r.attached_count === 0, 'the lost relay let go');
    await settler.settle();
    const dead = await rowOf(m4, (r) => r.state === 'LOST', 'LOST');
    assert.equal(dead.mount_end_reason, "The mount's daemon was no longer running, and the mount was detached.");
    assert.deepEqual(supervisor.ran(dep.pod).at(-1), ['unmount', m4], 'ctl unmount detached what the daemon left');
    assert.equal(supervisor.pod(dep.pod).mounts.size, 0);
    refusal(await openExec(B, dep.spelled, attachQ(m4), as(s1)), 409, 'SANDBOX_MOUNT_ENDED', /has ended: The mount's daemon was no longer running/);
    const shown = (await listed(dep)).agent.mount;
    assert.deepEqual(
      [shown.mountId, shown.state, shown.attached, shown.endReason, shown.endedAt],
      [m4, 'LOST', false, "The mount's daemon was no longer running, and the mount was detached.", (dead.ended_at as Date).toISOString()],
      'a mount that ended by itself stays in the list, with why',
    );

    // A mount the supervisor no longer has at all.
    const m5 = mountId();
    const c5 = await mounted(B, dep, mountQ(m5), s1);
    c5.ws.close(1000);
    await c5.closed;
    await rowOf(m5, (r) => r.attached_count === 0, 'no attachment');
    supervisor.forget(dep.pod, m5);
    await settler.settle();
    assert.equal((await rowOf(m5, (r) => r.state === 'LOST', 'LOST')).mount_end_reason, 'The sandbox no longer had the mount.');
    assert.ok(!supervisor.ran(dep.pod).some((w) => w[0] === 'unmount' && w[1] === m5), 'nothing to detach');

    // A mount whose daemon died, and the next mount asked for before any settle pass: it is not refused by the row.
    const m6 = mountId();
    const c6 = await mounted(B, dep, mountQ(m6), s1);
    supervisor.kill(dep.pod, m6);
    assert.equal(await c6.closed, 1011);
    await rowOf(m6, (r) => r.attached_count === 0, 'the lost relay let go');
    const m7 = mountId();
    const c7 = await mounted(B, dep, mountQ(m7), s1);
    assert.deepEqual(supervisor.ran(dep.pod).slice(-3), [['status'], ['unmount', m6], ['mount', m7]]);
    assert.equal((await mountRow(m6)).state, 'LOST');
    assert.equal((await listed(dep)).agent.mount.mountId, m7, 'the list shows the live one');
    c7.ws.close(1000);
  });

  await t.test("9. an older image: ctl exits 2, the refusal's words, and no row", async () => {
    const old = await runningSandbox();
    supervisor.pod(old.pod).olderImage = true;
    const m = mountId();
    const c = opened(await openExec(B, old.spelled, mountQ(m), as(s1)));
    assert.equal(await c.closed, 1000, 'no retry will change it');
    assert.deepEqual(c.controls, [{ type: 'error', code: 'SANDBOX_MOUNT_UNSUPPORTED', status: 409, message: SANDBOX_MOUNT_UNSUPPORTED_MESSAGE }]);
    assert.equal(c.controls[0].message, 'This sandbox runs an older base image without mounts. Stop and wake it to use a mount.');
    for (let i = 0; (await mountRow(m)) !== undefined; i++) {
      if (i > 100) assert.fail('the refused mount left a row');
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal((await listed(old)).agent.mount, undefined);
    // Nothing is in the way of the next one, on an image that has mounts.
    supervisor.pod(old.pod).olderImage = false;
    const next = await mounted(B, old, mountQ(m), s1);
    next.ws.close(1000);
  });

  await t.test('10. the sandbox stops under a mount: the runner is told SANDBOX_STOPPED with the reason, 1000', async () => {
    const gone = await runningSandbox();
    const m = mountId();
    const c = await mounted(B, gone, mountQ(m), s1);
    await sql.query(`UPDATE managed_sandbox SET state = 'STOPPED', stop_reason = 'IDLE', stopped_at = now() WHERE id = $1`, [gone.id]);
    supervisor.drop(gone.pod, m); // the Pod goes, and its pods/exec with it
    assert.equal(await c.closed, 1000);
    assert.deepEqual(last(c), { type: 'end', reason: 'SANDBOX_STOPPED', message: 'The sandbox stopped, and its mount with it.', stopReason: 'IDLE' });
    refusal(await openExec(B, gone.spelled, attachQ(m), as(s1)), 409, 'SANDBOX_NOT_RUNNING');
  });

  await t.test('11. a refused mount leaves no RUNNING row: a setup error leaves none, a setup lost under the runner ends LOST with why', async () => {
    const box = await runningSandbox();
    const pod = supervisor.pod(box.pod);

    // `ctl mount` refuses before `mounted`: the runner gets its words, and the row goes.
    pod.setup = 'The worktree daemon stopped during mount setup.';
    const refused = mountId();
    const c = opened(await openExec(B, box.spelled, mountQ(refused), as(s1)));
    assert.equal(await c.closed, 1000, 'a refusal, not a reattach');
    assert.deepEqual(c.controls, [{ type: 'error', message: 'The worktree daemon stopped during mount setup.' }]);
    for (let i = 0; (await mountRow(refused)) !== undefined; i++) {
      if (i > 100) assert.fail('the refused mount left a row');
      await new Promise((r) => setTimeout(r, 50));
    }

    // What .3 showed after an unmount: the setup waits, the runner hears nothing for 10 s and drops the relay, and
    // `ctl mount` tears the mount down. The runner's reattach is told the mount is gone, and so is the row.
    pod.setup = 'hold';
    const lost = mountId();
    const first = opened(await openExec(B, box.spelled, mountQ(lost), as(s1)));
    assert.equal((await rowOf(lost, (r) => r.attached_count === 1, 'the mount under setup')).state, 'RUNNING');
    first.ws.close(1000);
    await first.closed;
    await first.waitFor(() => !pod.mounts.has(lost), 'ctl mount tore the mount down');
    const again = opened(await openExec(B, box.spelled, attachQ(lost), as(s1)));
    assert.equal(await again.closed, 1000, 'no further reattach');
    assert.deepEqual(again.controls, [{ type: 'end', reason: 'lost', message: 'the mount is gone' }]);
    const row = await rowOf(lost, (r) => r.state !== 'RUNNING', 'its end');
    assert.deepEqual([row.state, row.mount_end_reason], ['LOST', 'the mount is gone'], 'the row ends with the refusal');
    assert.equal((await listed(box)).agent.mount.state, 'LOST');

    // Neither is in the way of the next mount.
    pod.setup = null;
    const next = await mounted(B, box, mountQ(mountId()), s1);
    next.ws.close(1000);
  });

  await t.test("12. a landing step's sandbox: its runner mounts and reattaches without a session; a session and the owner still cannot", async () => {
    // agent-first-landing.md §6.4.1, tree "mount": the claim's runner serves the candidate's checkout into the step's
    // own sandbox, which no session reaches.
    const box = await runningSandbox();
    await sql.query(`UPDATE managed_sandbox SET purpose = $2, created_by_session_id = NULL WHERE id = $1`, [box.id, `[landingStep:${randomUUID()}] landing shell attempt 1: Unit suite`]);
    const m = mountId();
    refusal(await openExec(B, box.spelled, mountQ(m), as(s1)), 403, 'SANDBOX_LANDING_STEP_LOCKED');
    refusal(await openExec(B, box.spelled, [...mountQ(m), byLogin]), 403, 'SANDBOX_MOUNT_NEEDS_SESSION');
    assert.deepEqual(supervisor.ran(box.pod), [], 'none of them reached the sandbox');

    const c = opened(await openExec(B, box.spelled, mountQ(m), as()));
    await c.waitFor(() => c.controls.length > 0, 'the first word of the mount');
    assert.deepEqual(c.controls[0], { id: m, mode: 'read-write', type: 'mounted' });
    const row = await rowOf(m, (r) => r.attached_count === 1, 'its attachment');
    assert.deepEqual([row.state, row.session_id, row.mount_mode], ['RUNNING', null, 'READ_WRITE']);

    // Its reattach (B, the apiserver the earlier cases leave running); a session's and the owner's are refused.
    refusal(await openExec(B, box.spelled, attachQ(m), as(s1)), 403, 'SANDBOX_LANDING_STEP_LOCKED');
    refusal(await openExec(B, box.spelled, [...attachQ(m), byLogin]), 403, 'SANDBOX_MOUNT_NOT_YOURS');
    const again = opened(await openExec(B, box.spelled, attachQ(m), as()));
    await again.waitFor(() => again.controls.length > 0, 'the reattach');
    assert.equal(again.controls[0].type, 'mounted');
    assert.equal(await c.closed, 1000, 'the relay it replaced closes');
    assert.equal((await rowOf(m, (r) => r.mount_holder === 2, 'the second holder')).session_id, null);

    // A runner with no session still mounts no sandbox but a landing step's.
    const plain = await runningSandbox();
    refusal(await openExec(B, plain.spelled, mountQ(mountId()), as()), 403, 'SANDBOX_MOUNT_NEEDS_SESSION');

    // The runner unmounts it when the step ends.
    const un = opened(await openExec(B, box.spelled, unmountQ(m), as()));
    await un.waitFor(() => un.controls.some((x) => x.type === 'unmounted'), 'the unmount');
    assert.equal((await rowOf(m, (r) => r.state !== 'RUNNING', 'its end')).state, 'EXITED');
  });
});
