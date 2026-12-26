import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';

import type { MacMachine } from '../managed-runners/mac-channel-client';
import type { MacosHost } from '../managed-runners/macos-sandbox-profile';
import { encodeFrame, FrameReader } from '../managed-runners/sandbox-exec-protocol';
import { TEST_MACOS_DIGEST } from './macos-sandbox-profile.fixture';

/**
 * One Mac's host channel (src/vm-init/internal/macchannel) over real HTTP and WebSockets on 127.0.0.1, with its rules
 * and none of its machines: a create is answered once the machine is ready and a failed one is forgotten, a delete once
 * it is gone, a reset goes on without its caller, and an exec is framed as `pods/exec`. The guest agent it plays runs
 * `echo`, `false`, `cat` and `sleep`, and a shell that knows `exit N`.
 */

// eslint-disable-next-line @typescript-eslint/no-require-imports
const WS = require('ws') as {
  WebSocketServer: new (o: { noServer: true; handleProtocols: (offered: Set<string>) => string | false }) => { handleUpgrade(r: IncomingMessage, s: Duplex, h: Buffer, cb: (ws: Ws) => void): void };
};
interface Ws {
  readyState: number;
  on(e: 'message', l: (d: Buffer) => void): Ws;
  on(e: 'close', l: () => void): Ws;
  send(d: Buffer): void;
  close(code?: number): void;
  terminate(): void;
}
type Refusal = { status: number; code: string; message: string };
type Failure = { reason: string; message: string };

export const MAC_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const TOKEN = 'a-token-of-a-fake-mac-channel-0123456789';

interface Command { id: string; machine: string; tty: boolean; exit: { code?: number; killed?: string; at: string; offset: number } | null; offset: number; say: (frame: Buffer) => void }

export class FakeMacChannel {
  readonly machines = new Map<string, MacMachine>();
  /** The uids of the creates and deletes asked for, and every exec's argv, in order. */
  readonly creates: string[] = [];
  readonly deletes: string[] = [];
  readonly execs: string[][] = [];
  /** What each run was told in its first stdin record. */
  readonly runs: Array<Record<string, unknown>> = [];
  readonly files = new Map<string, Buffer>();
  maxMachines = 1;
  consoleLocked: boolean | null = false;
  /** When true, create refuses CONSOLE_LOCKED while info() may still report the console unlocked. */
  createConsoleLocked = false;
  baked = true;
  /** The guest's clock against this process's. */
  skewMs = 0;
  /** Every create ends so instead of ready, once it is let go. */
  createFails: Refusal | null = null;
  /** Creates, and resets, wait for `letGo`. */
  hold = false;
  resetFails: Failure | null = null;
  /** What the agent says on stderr beside a screenshot. */
  screenshotNote = '';
  host!: MacosHost;

  private readonly server = http.createServer((req, res) => void this.answer(req, res).catch((error: Error) => this.say(res, 500, { code: 'INTERNAL', message: error.message })));
  private readonly wss = new WS.WebSocketServer({ noServer: true, handleProtocols: (offered) => (offered.has('v5.channel.k8s.io') ? 'v5.channel.k8s.io' : false) });
  private readonly sockets = new Set<Ws>();
  private readonly held = new Set<() => void>();
  /** Ends the wait of a create whose machine is deleted: it is answered at once, as the channel does. */
  private readonly abandon = new Map<string, () => void>();
  private readonly resets = new Map<string, Promise<boolean>>();
  private readonly commands = new Map<string, Command>();
  private readonly making = new Map<string, Promise<Refusal | null>>();
  private readonly dir = mkdtempSync(path.join(tmpdir(), 'fake-mac-'));
  private port = 0;
  private seq = 0;

  static async start(name = 'mac-1'): Promise<FakeMacChannel> {
    const mac = new FakeMacChannel();
    const token = path.join(mac.dir, 'token');
    writeFileSync(token, TOKEN + '\n', { mode: 0o600 });
    mac.server.on('upgrade', (req, socket, head) => mac.upgrade(req, socket as Duplex, head));
    await mac.listen(0);
    mac.host = { name, url: `http://127.0.0.1:${mac.port}`, tokenSecret: token };
    return mac;
  }

  private listen(port: number): Promise<void> {
    return new Promise((resolve) => this.server.listen(port, '127.0.0.1', () => {
      this.port = (this.server.address() as AddressInfo).port;
      resolve();
    }));
  }

  /** The Mac is out of reach: no connection is made. Its machines go on. */
  async down(): Promise<void> {
    for (const ws of this.sockets) ws.terminate();
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  up(): Promise<void> {
    return this.listen(this.port);
  }

  async stop(): Promise<void> {
    this.letGo();
    if (this.server.listening) await this.down();
    rmSync(this.dir, { recursive: true, force: true });
  }

  /** What `hold` holds goes on. */
  letGo(): void {
    this.hold = false;
    for (const go of this.held) go();
    this.held.clear();
  }

  /** A machine's own supervisor ends it, as after a breach or a guest that went. */
  fail(sandboxId: string, failure: Failure): void {
    const machine = this.machines.get('ms-' + sandboxId)!;
    Object.assign(machine, { phase: 'failed', ready: false, failure });
  }

  private wait(): Promise<void> {
    return this.hold ? new Promise((resolve) => this.held.add(resolve)) : Promise.resolve();
  }

  private say(res: ServerResponse, status: number, body?: unknown): void {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body === undefined ? undefined : JSON.stringify(body));
  }

  private async answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return this.say(res, 401, { code: 'UNAUTHORIZED', message: 'A request carries the channel\'s token.' });
    const url = new URL(req.url!, 'http://mac');
    const name = /^\/v1\/machines\/([^/]+)$/.exec(url.pathname)?.[1];
    if (req.method === 'GET' && url.pathname === '/v1/info') {
      return this.say(res, 200, {
        schemaVersion: 1, instanceId: this.host.name, host: { freeBytes: 200e9 }, minFreeBytes: 50e9, maxMachines: this.maxMachines, consoleLocked: this.consoleLocked,
        images: [{ profile: 'macos26-dev', digest: TEST_MACOS_DIGEST, baked: this.baked }],
      });
    }
    if (req.method === 'GET' && url.pathname === '/v1/machines') return this.say(res, 200, { machines: [...this.machines.values()] });
    const machine = name ? this.machines.get(name) : undefined;
    if (req.method === 'GET' && name) return machine ? this.say(res, 200, machine) : this.say(res, 404, { code: 'NOT_FOUND', message: `This channel has no machine "${name}".` });
    if (req.method === 'PUT' && name) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString()) as { uid: string; profile: string };
      if (name !== 'ms-' + body.uid || body.profile !== 'macos26-dev') return this.say(res, 400, { code: 'PARAMETER_REFUSED', message: 'The name is ms-<uid>.' });
      this.creates.push(body.uid);
      const there = this.machines.has(name);
      const refusal = await this.make(name, body.uid);
      return refusal ? this.say(res, refusal.status, refusal) : this.say(res, there ? 200 : 201, this.machines.get(name));
    }
    if (req.method === 'DELETE' && name) {
      const uid = url.searchParams.get('uid');
      if (!machine) {
        if (uid) this.deletes.push(uid);
        return this.say(res, 404, { code: 'NOT_FOUND', message: `This channel has no machine "${name}".` });
      }
      if (url.searchParams.get('uid') !== machine.uid) return this.say(res, 409, { code: 'UID_MISMATCH', message: 'Another machine has that name.' });
      this.deletes.push(machine.uid);
      this.machines.delete(name);
      this.abandon.get(name)?.();
      this.endAll(name, 'SANDBOX_STOPPED');
      return this.say(res, 204);
    }
    this.say(res, 404, { code: 'NOT_FOUND', message: 'No such route.' });
  }

  private make(name: string, uid: string): Promise<Refusal | null> {
    let made = this.making.get(name);
    if (!made) {
      made = this.machines.has(name) ? Promise.resolve(null) : this.boot(name, uid);
      this.making.set(name, made);
      void made.finally(() => this.making.delete(name));
    }
    return made;
  }

  private async boot(name: string, uid: string): Promise<Refusal | null> {
    if (this.createConsoleLocked || this.consoleLocked !== false) return { status: 409, code: 'CONSOLE_LOCKED', message: 'The console is locked. Unlock it.' };
    if (this.machines.size >= this.maxMachines) return { status: 429, code: 'MACHINE_LIMIT', message: `This Mac runs at most ${this.maxMachines} machines.` };
    const machine: MacMachine = { name, uid, profile: 'macos26-dev', image: TEST_MACOS_DIGEST, startedAt: new Date().toISOString(), phase: 'starting', ready: false };
    this.machines.set(name, machine);
    await Promise.race([this.wait(), new Promise<void>((resolve) => this.abandon.set(name, resolve))]);
    this.abandon.delete(name);
    if (this.machines.get(name) !== machine) return { status: 409, code: 'MACHINE_DELETED', message: 'The machine was deleted.' };
    if (this.createFails) {
      this.machines.delete(name);
      return this.createFails;
    }
    Object.assign(machine, { phase: 'ready', ready: true });
    return null;
  }

  // ---- exec ----------------------------------------------------------------------------------------------------------

  private upgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const url = new URL(req.url!, 'http://mac');
    const machine = this.machines.get(/^\/v1\/machines\/([^/]+)\/exec$/.exec(url.pathname)?.[1] ?? '');
    const argv = url.searchParams.getAll('command');
    const refuse = (status: number, code: string) => socket.end(`HTTP/1.1 ${status} Refused\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n${JSON.stringify({ code, message: `${code}.` })}`);
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return void refuse(401, 'UNAUTHORIZED');
    if (!machine) return void refuse(404, 'NOT_FOUND');
    if ([...url.searchParams.keys()].some((key) => !['command', 'stdin', 'stdout', 'stderr'].includes(key))) return void refuse(400, 'PARAMETER_REFUSED');
    if (!machine.ready && !(argv[0] === 'reset' && machine.phase === 'resetting')) return void refuse(409, 'MACHINE_NOT_READY');
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.sockets.add(ws);
      ws.on('close', () => this.sockets.delete(ws));
      this.execs.push(argv);
      this.serve(machine, argv, ws);
    });
  }

  private serve(machine: MacMachine, [verb, ...args]: string[], ws: Ws): void {
    const say = (channel: number, data: Buffer) => { if (ws.readyState === 1) ws.send(Buffer.concat([Buffer.from([channel]), data])); };
    const exit = (code: number) => {
      say(3, Buffer.from(JSON.stringify(code === 0 ? { metadata: {}, status: 'Success' }
        : { metadata: {}, status: 'Failure', reason: 'NonZeroExitCode', code: 500, details: { causes: [{ reason: 'ExitCode', message: String(code) }] } })));
      ws.close(1000);
    };
    const refused = (why: string) => { say(2, Buffer.from(`orbit-mac-channel: ${why}\n`)); exit(125); };
    if (verb === 'status') {
      const commands = [...this.commands.values()].filter((c) => c.machine === machine.name).map((c) => ({ id: c.id, state: c.exit ? 'ended' : 'running', tty: c.tty, attached: 0, startedAt: '', outputBytes: c.offset, ...(c.exit && { exit: c.exit }) }));
      say(1, Buffer.from(JSON.stringify({ proto: 1, profile: 'macos26-dev', agentVersion: 'fake', instance: 'i', utc: new Date(Date.now() + this.skewMs).toISOString(), commandCount: commands.length, commands })));
      return exit(0);
    }
    if (verb === 'screenshot') {
      say(1, MAC_PNG);
      if (this.screenshotNote) say(2, Buffer.from(`${this.screenshotNote}\n`));
      return exit(0);
    }
    if (verb === 'reset') {
      void this.reset(machine, args[0]).then((ready) => (ready ? exit(0) : refused('the reset failed')), (error: Error) => refused(error.message));
      return;
    }
    if (verb === 'kill') {
      const command = this.commands.get(args[0]);
      if (!command || command.exit) return refused(`no command "${args[0]}" runs in this sandbox`);
      this.end(command, { killed: 'KILLED' });
      say(1, Buffer.from(JSON.stringify({ processes: 1, left: 0 })));
      return exit(0);
    }
    if (verb === 'tar-in') {
      const parts: Buffer[] = [];
      ws.on('message', (d) => {
        if (d[0] === 0) parts.push(d.subarray(1));
        else if (d[0] === 255) {
          this.files.set(args[0], Buffer.concat(parts));
          exit(0);
        }
      });
      return;
    }
    if (verb === 'tar-out') {
      const bytes = this.files.get(args[0]);
      if (!bytes) return refused(`${args[0]}: no such file or directory`);
      say(1, bytes);
      return exit(0);
    }
    if (verb !== 'run') return refused(`the fake guest agent has no ${verb}`);
    const reader = new FrameReader();
    let command: Command | null = null;
    let argv: string[] | undefined;
    ws.on('message', (d) => {
      if (d[0] !== 0) return;
      for (const { kind, payload } of reader.push(d.subarray(1))) {
        if (!command) {
          const record = JSON.parse(payload.toString()) as { argv?: string[]; tty?: boolean };
          this.runs.push(record);
          argv = record.argv;
          const made: Command = {
            id: `${String(++this.seq).padStart(16, '0')}`, machine: machine.name, tty: record.tty === true, exit: null, offset: 0,
            say: (frame) => {
              say(1, frame);
              const end = made.exit;
              if (end) exit(end.killed ? 255 : end.code ?? 0);
            },
          };
          command = made;
          this.commands.set(made.id, made);
          made.say(encodeFrame(3, Buffer.from(JSON.stringify({ started: { id: made.id, offset: 0 } }))));
          if (!argv) this.print(made, '% ');
          else if (argv[0] === 'echo') { this.print(made, argv.slice(1).join(' ') + '\n'); this.end(made, { code: 0 }); }
          else if (argv[0] === 'false') this.end(made, { code: 1 });
        } else if (kind === 0 && !command.exit) {
          if (!argv) {
            const typed = /exit (\d+)/.exec(payload.toString());
            this.print(command, payload);
            if (typed) this.end(command, { code: Number(typed[1]) });
          } else if (argv[0] === 'cat') {
            if (payload.length) this.print(command, payload);
            else this.end(command, { code: 0 });
          }
        }
      }
    });
  }

  private print(command: Command, text: string | Buffer): void {
    const frame = encodeFrame(1, Buffer.from(text as string));
    command.offset += frame.length;
    command.say(frame);
  }

  private end(command: Command, how: { code?: number; killed?: string }): void {
    if (command.exit) return;
    command.exit = { ...how, at: new Date().toISOString(), offset: command.offset };
    command.say(encodeFrame(3, Buffer.from(JSON.stringify({ exit: command.exit }))));
  }

  private endAll(machine: string, killed: string): void {
    for (const command of this.commands.values()) {
      if (command.machine !== machine) continue;
      this.end(command, { killed });
      this.commands.delete(command.id);
    }
  }

  private reset(machine: MacMachine, id: string): Promise<boolean> {
    let done = this.resets.get(id);
    if (!done) {
      if (machine.phase === 'resetting') return Promise.reject(new Error('another reset is in progress'));
      if (this.consoleLocked !== false) return Promise.reject(new Error('CONSOLE_LOCKED: the console is locked. Unlock it.'));
      Object.assign(machine, { phase: 'resetting', ready: false, resetId: id });
      this.endAll(machine.name, 'SANDBOX_RESET');
      done = this.wait().then(() => {
        if (this.resetFails) Object.assign(machine, { phase: 'failed', failure: this.resetFails });
        else Object.assign(machine, { phase: 'ready', ready: true });
        return !this.resetFails;
      });
      this.resets.set(id, done);
    }
    return done;
  }
}
