import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';

import {
  HttpException,
  Inject,
  Injectable,
  Logger,
  Module,
  type OnApplicationBootstrap,
  type OnModuleDestroy,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { toUuid } from '@orbit/shared';
import type { ManagedSandbox } from '@prisma/client';
import { Subject } from 'rxjs';

import { planEndedFor } from '../accounts/allowances';
import { AuthModule } from '../auth/auth.module';
import { DisabledAccounts } from '../auth/disabled-accounts';
import { PAT_PREFIX } from '../auth/pat.service';
import { timeLoopTick, type LoopTick } from '../common/background-loop-metrics';
import { sha256 } from '../common/crypto.util';
import { untilStopping } from '../common/graceful-stop';
import { answerUpgrade, routeUpgrades } from '../common/upgrade-routes';
import { isDriveMountToken } from '../drive/drive-mount-credential';
import { PrismaService } from '../prisma/prisma.service';
import { admitRunner, RUNNER_OWNER_STATE } from '../runner-api/runner-auth.guard';
import { parseMountReport } from './kept-mount';
import type { KubeExec, KubeExecOptions } from './kube-client';
import { authorizeManagedRunnerInstance } from './managed-runner-instance';
import { SANDBOX_INIT, WINDOWS_CONTAINER } from './managed-sandbox-pods';
import { isLandingShellStepSandbox, SandboxControl } from './sandbox-control';
import { queuedNotRunning } from './sandbox-queue';
import {
  attachExec,
  attachAdb,
  beatExec,
  detachExec,
  dropExec,
  endExec,
  EXEC_HEARTBEAT_MS,
  EXEC_SANDBOX_STATES,
  ExecAttachRefused,
  execEndOf,
  nameExec,
  settleExec,
  unheldExecs,
  type ExecAttachment,
  type SupervisorCommand,
  type SupervisorEnd,
} from './sandbox-exec-records';
import {
  directPeer,
  grantMountDirect,
  MOUNT_DIRECT_PORT,
  SANDBOX_MOUNT_DIRECT_UNSUPPORTED,
  SANDBOX_MOUNT_DIRECT_UNSUPPORTED_MESSAGE,
  staleMountPeerPolicies,
  type MountDirectGrant,
} from './sandbox-mount-direct';
import {
  beatMount,
  ctlUnmount,
  detachMount,
  dropMount,
  endMount,
  mountFate,
  mountToUnmount,
  reportMount,
  retakeMount,
  SANDBOX_MOUNT_NEEDS_SESSION,
  SANDBOX_MOUNT_SUPERSEDED,
  SANDBOX_MOUNT_UNSUPPORTED,
  SANDBOX_MOUNT_UNSUPPORTED_MESSAGE,
  settleMount,
  supervisorMounts,
  takeMount,
  unheldMount,
  unmountAsked,
  unmountedMount,
  type MountAttachment,
  type SupervisorMount,
} from './sandbox-mount-records';
import {
  checkExecPaths,
  controlMessage,
  ctlCommand,
  endMessage,
  ExecQueryRefused,
  encodeFrame,
  execKindRefusal,
  FrameReader,
  KIND_CONTROL,
  KIND_MOUNT,
  KIND_STDERR,
  KIND_STDIN,
  KIND_STDOUT,
  MAX_FRAME,
  message,
  parseExecQuery,
  SANDBOX_COPY_MAX_BYTES,
  SANDBOX_EXEC_BAD_REQUEST,
  stoppedWhy,
  WINDOWS_RUN_RECORD_MAX,
  windowsRunRecord,
  macosRunRecord,
  type ExecRequest,
} from './sandbox-exec-protocol';
import { SANDBOX_RUNTIME, type SandboxRuntime } from './sandbox-worker';

/**
 * The sandbox exec relay (docs/sandbox-design.md §8; task T13): `GET /api/sandboxes/:id/exec`, a WebSocket that
 * speaks sandbox-exec-protocol.ts to the client and relays it to a `pods/exec` in the sandbox's run Pod, which runs the
 * supervisor's `ctl` (never the command itself).
 *
 *   - Present only while sandboxes are on in this process (SANDBOX_RUNTIME); off, the path is one the apiserver lacks.
 *   - Who: the calling runner's credential (`Authorization: Bearer` or `X-Runner-Token`, a managed runner's instance
 *     headers included), with `X-Orbit-Session-Id` naming a live session of the account that runner hosts, or none for
 *     the owner's own terminal (S17); or the owner's web login as `?access_token=`. A personal access token, a terminal
 *     credential and a Drive mount credential are refused. Another account's sandbox, and a purged one, are 404.
 *   - run and attach go through `ctl run|attach --frames` with stdin attached, so a client that vanishes is noticed at
 *     once by the supervisor, which keeps the command and kills it after 10 minutes with no client (T5). Copies are
 *     `ctl tar-in|tar-out` with the tar as the exec's own stdin or stdout, at most 2 GiB. kill is `ctl kill`.
 *   - Each command or copy is a managed_sandbox_exec row (sandbox-exec-records.ts): at most 8 attached clients per
 *     sandbox across every apiserver, a heartbeat every 30 s with the client's ping, `last_exec_at`, and how it ended.
 *     No byte of a command, and not its command line, is logged or stored.
 *   - A stopping apiserver (a deploy) closes its sockets with 1012 and leaves the commands running; their clients
 *     reattach elsewhere. A copy cannot reattach — its tar would start over — so one in flight when the stop
 *     begins is let to finish first, up to COPY_DRAIN_MS, and only then closed 1012 with "retry the copy"; the
 *     whole drain stays inside the stop's own budget (graceful-stop.ts's DRAIN_MS, STOP_MS). A stopped sandbox
 *     closes them with SANDBOX_STOPPED.
 *   - Every SETTLE_MS each apiserver brings the rows no relay holds in line with `ctl status`, so a command that ended
 *     or was killed with no client attached is recorded too.
 *   - A worktree mount rides the same socket (docs/sandbox-worktree-mount-plan.md §6.3.1, §6.5, §6.6.3): `op=mount`
 *     and `op=mount-attach` run `ctl mount|mount-attach <id>` and carry kind-4 messages both ways, one fragment a
 *     frame, counted and never read or logged (the first holds the mount's secret); `op=unmount` is a query, as kill
 *     is. The mount's row and who may do what are sandbox-mount-records.ts. The socket closes with 1000 when the mount
 *     is over, 1011 when the `pods/exec` is lost and 1012 when this apiserver stops; after the last two the mounting
 *     session reattaches, and the daemon in the sandbox has gone on meanwhile.
 *   - A Cloud runner's mount may go direct (sandbox-mount-direct.ts, plan §6.13): `op=mount-direct` runs
 *     `ctl mount-direct <id>` once and answers the daemon's address; from then on the socket carries control messages
 *     only, and once the runner says `direct-attached` it holds the mount's row as a mount relay does, without a
 *     `pods/exec`. No mount message crosses it.
 */

const ROUTE = /^\/api\/sandboxes\/([^/]+)\/exec\/?$/;
/** The largest message a client may send: a stdin frame, or a mount fragment, that the supervisor takes whole. */
export const MAX_CLIENT_MESSAGE = MAX_FRAME + 1;
/** How the exec route's WebSocket server is made: a message over MAX_CLIENT_MESSAGE closes its socket with 1009. */
export const EXEC_WS_OPTIONS = { noServer: true, maxPayload: MAX_CLIENT_MESSAGE, perMessageDeflate: false, clientTracking: false } as const;
/** Output waiting for a slow client past this pauses the sandbox's side until it falls below RESUME_BELOW. */
const PAUSE_ABOVE = 4 << 20;
const RESUME_BELOW = 1 << 20;
/** Stdin waiting for the sandbox past this pauses the client. */
const STDIN_PAUSE_ABOVE = 4 << 20;
/** How often the rows no relay holds are settled against the supervisor. */
export const SETTLE_MS = 60_000;
/** How long `ctl status` may take. */
const CTL_QUERY_TIMEOUT_MS = 30_000;
/** How long a stopping apiserver waits for its relays' last row writes. */
const DRAIN_WRITES_MS = 5_000;
/**
 * How long a stopping apiserver lets a copy in flight finish before closing its socket with 1012: a copy cannot
 * reattach, so cutting it at the stop's first moment fails it, and a deploy otherwise stops nothing it does not
 * have to. Inside the stop's own budget: the stop begins the drain when the streams end (t ≈ 0 of STOP_MS 25 s)
 * and onModuleDestroy waits out the rest of it, so with the shutdown hooks and the linger the stop still ends
 * well inside `docker stop`'s 30 s. ORBIT_SANDBOX_COPY_DRAIN_MS overrides it, for the pg spec and for an
 * operator whose copies need longer and whose stop grace allows it.
 */
export const COPY_DRAIN_MS = Number(process.env.ORBIT_SANDBOX_COPY_DRAIN_MS) || 15_000;

// The `ws` package, as far as this file uses it (it ships no types of its own).
interface WsSocket {
  readonly readyState: number;
  on(event: 'message', listener: (data: Buffer | ArrayBuffer | Buffer[], isBinary: boolean) => void): this;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;
  on(event: 'pong', listener: () => void): this;
  send(data: Uint8Array | string, options: { binary: boolean }, cb?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  ping(): void;
  pause(): void;
  resume(): void;
  terminate(): void;
}
interface WsServer {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, done: (ws: WsSocket) => void): void;
  close(): void;
}
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { WebSocketServer } = require('ws') as {
  WebSocketServer: new (options: { noServer: true; maxPayload: number; perMessageDeflate: boolean; clientTracking: boolean }) => WsServer;
};
const WS_OPEN = 1;

/** A refusal answered on the upgrade request, before any WebSocket. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly body: string | Record<string, unknown>,
  ) {
    super(typeof body === 'string' ? body : String(body.message ?? ''));
  }
}

/** The first stdin record of a Windows or macOS run. */
function runRecordOf(kind: ManagedSandbox['kind'], request: Extract<ExecRequest, { op: 'run' }>, env: string[]): Buffer {
  return kind === 'MACOS' ? macosRunRecord(request, env) : windowsRunRecord(request, env);
}

/** The row's image environment, as the strings it holds. */
function imageEnvOf(sandbox: Pick<ManagedSandbox, 'imageEnv'>): string[] {
  return Array.isArray(sandbox.imageEnv) ? (sandbox.imageEnv as unknown[]).filter((e): e is string => typeof e === 'string') : [];
}

function asBuffer(data: Buffer | ArrayBuffer | Buffer[]): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

/** Who is asking: the account, the session (null: the owner), and how. */
interface ExecCaller {
  accountId: string;
  sessionId: string | null;
  via: 'runner' | 'web';
  /** A Cloud runner's mapping, when its instance authenticated: whether the mount's direct path reaches it. */
  managedRunner: string | null;
  /** That Cloud runner's own id: whose standing mounts a preview keeps (kept-mount.ts). */
  cloudRunnerId: string | null;
}

/**
 * A mount's direct path (sandbox-mount-direct.ts), as one relay takes part in it: on op=mount, whether its `mounted`
 * offers the path; on op=mount-direct, the grant, the session it was granted to, and how the relay takes the mount's
 * place in this process once it holds the row.
 */
export interface RelayDirect {
  offer?: boolean;
  grant?: MountDirectGrant;
  sessionId?: string;
  hold?: (relay: ExecRelay) => void;
}

export interface SandboxExecDeps {
  prisma: PrismaService;
  runtime: SandboxRuntime;
  log: Pick<Logger, 'log' | 'warn' | 'error'>;
  now: () => Date;
}

/** One client's socket and its `pods/exec`, from the upgrade to the close. */
export class ExecRelay {
  private ws: WsSocket | null = null;
  private exec: KubeExec | null = null;
  private ended = false;
  private alive = true;
  private timer?: ReturnType<typeof setInterval>;
  private readonly reader = new FrameReader();
  private commandId: string | null = null;
  /** The supervisor's exit came through: the end is told, whatever the exec does next. */
  private exited = false;
  private unsent = 0;
  private sandboxPaused = false;
  private stdinQueued = 0;
  /** Settles once the `pods/exec` is open, or will never be: stdin that came before it waits for it, in order. */
  private markOpened!: () => void;
  private readonly opened = new Promise<void>((resolve) => (this.markOpened = resolve));
  private stdinChain: Promise<void> = this.opened;
  private clientPaused = false;
  private copied = 0;
  private deviceOutput = 0;
  private deviceAck = 0;
  private stderrTail = '';
  private readonly began = Date.now();
  /** op=mount and op=mount-attach: this relay's hold on the mount's row; op=mount-direct's once it is claimed. */
  private mountAt: MountAttachment | null;
  /** op=mount-direct: a `direct-attached` is being recorded. */
  private claiming = false;
  /** The supervisor said `mounted`: from then on a mount's row is never dropped. */
  private mounted = false;
  /** `ctl` sent a control frame of its own: it has the subcommand, whatever it then exits with. */
  private ctlSpoke = false;
  /** Kind-4 messages and their bytes, each way: counted for the log, never read. */
  private readonly mountTraffic = { toSandbox: 0, toSandboxBytes: 0, toClient: 0, toClientBytes: 0 };
  /** Kind-4 bytes the `pods/exec` took (its write settled): beside toSandboxBytes, how far the sandbox's side got. */
  private mountTaken = 0;
  /**
   * How long each side waited on the other, in ms: the client paused while the sandbox did not take its stdin, the
   * sandbox paused while the client did not read. With mountTaken, the log says on which side of this apiserver a
   * slow mount stream waited (task 359uHmaoUfHEkcWT74oXB).
   */
  private readonly held = { client: 0, clientSince: 0, sandbox: 0, sandboxSince: 0 };
  /** Row writes still in flight, awaited by a stopping apiserver. */
  readonly writes = new Set<Promise<unknown>>();

  constructor(
    private readonly deps: SandboxExecDeps,
    readonly sandbox: Pick<ManagedSandbox, 'id' | 'accountId' | 'podName' | 'imageEnv' | 'imageWorkingDir'> & { kind?: ManagedSandbox['kind']; macHost?: string | null },
    private readonly request: ExecRequest,
    private readonly attachment: ExecAttachment | MountAttachment | null,
    private readonly onEnd: (relay: ExecRelay) => void,
    /** op=unmount: the row of the mount it unmounts, and whether somebody asked for it, naming no mount. */
    private readonly unmounting: { execId: string; mountId: string; asked: boolean } | null = null,
    private readonly resetRow: string | null = null,
    private readonly direct: RelayDirect = {},
    /** The Cloud runner whose socket this is; null for any other caller. */
    private readonly cloudRunnerId: string | null = null,
  ) {
    this.mountAt = this.mounting && attachment && 'holder' in attachment ? attachment : null;
  }

  /** The Android-shaped ops: adb, and the one-shot screenshot and reset that Windows and macOS take too. */
  private get android(): boolean {
    return this.request.op === 'adb' || this.request.op === 'emu-reset' || this.request.op === 'emu-screenshot';
  }

  /** Windows or macOS, whose run is told in its first stdin record. */
  private get machine(): boolean {
    return this.sandbox.kind === 'WINDOWS' || this.sandbox.kind === 'MACOS';
  }

  /** What a kind that is not Linux is called. */
  private get system(): string {
    return this.sandbox.kind === 'WINDOWS' ? 'Windows' : this.sandbox.kind === 'MACOS' ? 'macOS' : 'Android';
  }

  private get mounting(): boolean {
    return this.request.op === 'mount' || this.request.op === 'mount-attach';
  }

  /** op=mount-direct: a control socket for the mount's direct path, which carries no mount message. */
  private get directing(): boolean {
    return this.request.op === 'mount-direct';
  }

  /** A copy (tar-in or tar-out), which cannot reattach: a stopping apiserver lets one in flight finish first. */
  get copying(): boolean {
    return this.request.op === 'tar-in' || this.request.op === 'tar-out';
  }

  private record(work: () => Promise<unknown>): void {
    const p = work().catch((error: unknown) => this.deps.log.warn(`sandbox ${this.sandbox.id}: an exec row write failed: ${(error as Error).message}`));
    this.writes.add(p);
    void p.finally(() => this.writes.delete(p));
  }

  /** The WebSocket is open: start the `ctl` in the run Pod and relay both ways. */
  async start(ws: WsSocket): Promise<void> {
    this.ws = ws;
    const request = this.request;
    if (this.machine && request.op === 'run') {
      // A machine's run command is its first stdin record (§7): first in the stdin chain, before any client message.
      const record = runRecordOf(this.sandbox.kind!, request, imageEnvOf(this.sandbox));
      this.stdinChain = this.stdinChain.then(async () => {
        if (!this.ended && this.exec) await this.exec.write(record);
      }).catch(() => undefined);
    }
    ws.on('message', (data, isBinary) => {
      if (this.android && (!isBinary || asBuffer(data).length === 0)) this.end('client', 'Invalid Android frame', 1002);
      else if (isBinary) this.fromClient(asBuffer(data));
    });
    ws.on('close', () => this.end('client', 'the client closed the socket'));
    ws.on('error', () => this.end('client', "the client's connection failed"));
    ws.on('pong', () => {
      this.alive = true;
    });
    this.timer = setInterval(() => this.beat(), EXEC_HEARTBEAT_MS);
    this.timer.unref?.();

    const op = this.request.op;
    if (this.request.op === 'emu-reset') {
      this.send(controlMessage({ type: 'started', id: this.request.id }));
      try {
        while (!this.ended) {
          const row = await this.deps.prisma.managedSandboxExec.findUnique({ where: { id: this.resetRow! }, select: { state: true, exitCode: true } });
          if (this.ended) return;
          if (!row || row.state !== 'RUNNING') {
            if (row?.state === 'EXITED' && row.exitCode === 0) {
              this.send(controlMessage({ type: 'exit', code: 0 }));
              this.end('sandbox', `${this.system} reset completed`);
            } else this.fail(`${this.system} reset failed.`);
            return;
          }
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      } catch { this.end('server', 'Lost reset status', 1011); }
      return;
    }
    if (op === 'emu-screenshot') this.send(controlMessage({ type: 'started' }));
    const frames = op === 'adb' || op === 'run' || op === 'attach' || this.mounting;
    const env = imageEnvOf(this.sandbox);
    const command = ctlCommand(this.request, { env, workingDir: this.sandbox.imageWorkingDir }, this.sandbox.kind ?? 'LINUX');
    const query = op === 'kill' || op === 'unmount' || op === 'mount-direct';
    const out: Buffer[] = [];
    const since = this.deps.now();
    let exec: KubeExec;
    try {
      const { kube, macs } = this.deps.runtime.lifecycle;
      const options: KubeExecOptions = {
        command,
        ...(this.sandbox.kind === 'WINDOWS' ? { container: WINDOWS_CONTAINER } : this.android && { container: 'emulator' }),
        stdin: frames || op === 'tar-in',
        onStdout: (chunk) => {
          if (frames) this.fromCtl(chunk);
          else if (query) out.push(chunk);
          else this.copyOut(chunk);
        },
        onStderr: (chunk) => {
          if (op === 'tar-in' || op === 'tar-out') this.send(message(KIND_STDERR, chunk));
          else this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2000);
        },
      };
      // A macOS sandbox's machine is behind its Mac's channel, which frames an exec as pods/exec does.
      exec = this.sandbox.kind === 'MACOS' ? await macs.exec(this.sandbox.macHost ?? null, this.sandbox.podName!, options) : await kube.exec(this.sandbox.podName!, options);
    } catch (error) {
      if (this.android) return this.end('server', `The ${this.system} relay could not reach the ${this.machine ? 'machine' : 'device'}`, 1011);
      // A mount that never reached the sandbox is not one to reattach to.
      this.fail(`The sandbox could not be reached: ${(error as Error).message}`, op === 'mount' ? 1000 : 1011);
      return;
    }
    if (this.ended) {
      exec.close();
      return;
    }
    this.exec = exec;
    this.markOpened();
    try {
      const { exitCode } = await exec.done;
      if (op === 'adb' && !this.ended) {
        if (exitCode !== 0 && this.stderrTail.includes('ANDROID_ADB_TRANSPORT_LOST')) {
          this.send(controlMessage({ type: 'error', code: 'ANDROID_ADB_TRANSPORT_LOST', message: 'The device connection was lost.' }));
          this.end('sandbox', 'Device connection lost');
        } else this.end('sandbox', 'Android relay disconnected', 1011);
      } else if (this.mounting) {
        if (!this.exited) this.mountCtlGone(exitCode);
      } else if (frames) {
        if (!this.exited) this.lost(exitCode);
      } else if (op === 'unmount') {
        this.answerUnmount(Buffer.concat(out), exitCode, since);
      } else if (op === 'mount-direct') {
        this.answerDirect(Buffer.concat(out), exitCode);
      } else if (query) {
        this.answerKill(Buffer.concat(out), exitCode);
      } else if (!this.ended) {
        if (this.attachment) this.record(() => endExec(this.deps.prisma, this.attachment!.execId, 'EXITED', exitCode, this.deps.now()));
        // A Mac's agent says on stderr when the desktop may be incomplete in the screenshot it took.
        const note = op === 'emu-screenshot' && this.sandbox.kind === 'MACOS' ? this.stderrTail.trim() : '';
        this.send(controlMessage({ type: 'exit', code: exitCode, ...(note && { message: note }) }));
        this.end('sandbox', `the copy ended with ${exitCode}`, 1000);
      }
    } catch (error) {
      if (this.android) return this.end('sandbox', 'Android relay disconnected', 1011);
      if (frames && this.exited) return;
      if (this.mounting) return this.mountCtlGone(null, (error as Error).message);
      if (this.directing) return this.fail(`The sandbox could not be asked for the mount's direct path: ${(error as Error).message}`, 1011);
      if (!frames && !query && this.attachment) this.record(() => endExec(this.deps.prisma, this.attachment!.execId, 'LOST', null, this.deps.now()));
      this.lost(null, (error as Error).message);
    }
  }

  /**
   * The connection to the sandbox ended with no end from the supervisor. A sandbox that is stopping took the command
   * with it, which the client is told; otherwise the client reattaches, if it can.
   */
  private lost(exitCode: number | null, why?: string): void {
    if (this.ended) return;
    const said = this.stderrTail.trim() || why || (exitCode === null ? 'no status' : `ctl exited ${exitCode}`);
    const reattach = this.request.op === 'run' || this.request.op === 'attach';
    const lostIt = () => {
      if (this.ended) return;
      this.send(controlMessage({ type: 'error', message: `connection to the sandbox lost; the command's state is unknown (${said.slice(0, 300)})` }));
      this.end('sandbox', 'the connection to the sandbox was lost', reattach ? 1011 : 1000);
    };
    if (!reattach) return lostIt();
    void this.deps.prisma.managedSandbox
      .findUnique({ where: { id: this.sandbox.id }, select: { state: true, stopReason: true, failure: true } })
      .then((row) => {
        if (this.ended) return;
        if (row && (EXEC_SANDBOX_STATES as readonly string[]).includes(row.state)) return lostIt();
        this.stopped(row?.stopReason ?? null, row?.failure ?? null);
      })
      .catch(lostIt);
  }

  /**
   * The sandbox stopped under the command (§8, "close on stop"), told with its stop reason and the failure its row
   * records when they are known.
   */
  private stopped(stopReason: string | null, failure: string | null = null): void {
    const why = stoppedWhy(stopReason, failure);
    if (this.android) {
      this.send(controlMessage(this.machine
        ? { type: 'error', code: stopReason ? 'SANDBOX_STOPPED' : 'SANDBOX_RESET', message: stopReason ? `The ${this.system} sandbox stopped${why}.` : `The ${this.system} sandbox stopped or reset.` }
        : { type: 'error', code: stopReason ? 'SANDBOX_STOPPED' : 'ANDROID_DEVICE_RESET', message: stopReason ? `The Android device stopped${why}.` : 'The Android device stopped or reset.' }));
    } else if (this.mounting || this.directing) {
      this.send(controlMessage({ type: 'end', reason: 'SANDBOX_STOPPED', message: 'The sandbox stopped, and its mount with it.', ...(stopReason ? { stopReason } : {}) }));
    } else if (this.request.op === 'run' || this.request.op === 'attach') {
      const end = endMessage({ killed: 'SANDBOX_STOPPED' });
      this.send(controlMessage({ ...end, message: `${String(end.message)}${why}`, ...(stopReason ? { stopReason } : {}), ...(stopReason && failure ? { failure } : {}) }));
    } else {
      this.send(controlMessage({ type: 'error', message: 'The sandbox stopped during the copy.' }));
    }
    this.end('sandbox', 'the sandbox stopped', 1000);
  }

  private fail(text: string, code = 1000): void {
    if (this.request.op === 'run' && this.attachment && this.commandId === null) this.record(() => dropExec(this.deps.prisma, this.attachment!.execId));
    if (this.request.op === 'mount' && this.mountAt && !this.mounted) this.record(() => dropMount(this.deps.prisma, this.mountAt!));
    this.send(controlMessage({ type: 'error', message: text }));
    this.end('sandbox', text, code);
  }

  // ---- mount and mount-attach: kind 4 both ways, and the supervisor's own words ----------------------------------------

  /** `ctl mount`'s and `ctl mount-attach`'s frames: kind 4 to the client as it came, kind 3 read here, nothing else passed. */
  private fromMountCtl(frames: Array<{ kind: number; payload: Buffer }>): void {
    for (const { kind, payload } of frames) {
      if (kind === KIND_MOUNT) {
        this.mountTraffic.toClient++;
        this.mountTraffic.toClientBytes += payload.length;
        this.send(message(KIND_MOUNT, payload));
        continue;
      }
      if (kind !== KIND_CONTROL) continue;
      let control: { mounted?: unknown; attached?: unknown; end?: unknown; error?: unknown };
      try {
        control = JSON.parse(payload.toString('utf8'));
      } catch {
        continue;
      }
      if (control === null || typeof control !== 'object') continue;
      this.ctlSpoke = true;
      if (typeof control.error === 'string') {
        this.exited = true;
        // Before `mounted`, a mount's error is its refusal: nothing was mounted. Any other error says nothing of the
        // mount itself, which the daemon may still serve: the client reattaches, and that attach finds out.
        if (this.request.op === 'mount' && !this.mounted) this.fail(control.error);
        else this.fail(control.error, 1011);
        return;
      }
      if (control.mounted !== undefined) {
        this.mounted = true;
        this.send(controlMessage({
          ...(control.mounted !== null && typeof control.mounted === 'object' ? control.mounted : {}),
          type: 'mounted',
          ...(this.direct.offer ? { direct: true } : {}),
        }));
      }
      // `ctl mount-attach` reached the daemon: its features, which a mount whose first relay was lost before `mounted`
      // never heard, and the same offer as `mounted` (§6.13.7).
      if (control.attached !== undefined) {
        this.send(controlMessage({
          ...(control.attached !== null && typeof control.attached === 'object' ? control.attached : {}),
          type: 'attached',
          ...(this.direct.offer ? { direct: true } : {}),
        }));
      }
      if (control.end !== undefined) {
        const end = (control.end !== null && typeof control.end === 'object' ? control.end : { reason: control.end }) as { reason?: unknown; message?: unknown; unapplied?: unknown };
        const reason = typeof end.reason === 'string' && end.reason ? end.reason : 'ended';
        const said = typeof end.message === 'string' && end.message ? end.message : null;
        const unapplied = Array.isArray(end.unapplied) ? end.unapplied : undefined;
        this.exited = true;
        const at = this.mountAt;
        if (at) {
          const unmounted = reason === 'unmounted';
          this.record(async () => {
            await endMount(this.deps.prisma, at.execId, unmounted ? 'EXITED' : 'LOST', unmounted ? null : (said ?? `The supervisor ended the mount: ${reason}.`).slice(0, 500), this.deps.now());
            await this.deps.runtime.lifecycle.previewMountChanged(this.sandbox.id);
          });
        }
        this.mountOver(reason, said, unapplied);
        return;
      }
    }
  }

  /**
   * The mount is over, and the client is told so: no reattach. A write-behind daemon's list of the changes it had not
   * applied goes with it whenever the daemon left one, even an empty one: no list says the client cannot know.
   */
  private mountOver(reason: string, said: string | null, unapplied?: unknown[]): void {
    if (this.ended) return;
    this.send(controlMessage({ type: 'end', reason, ...(said ? { message: said } : {}), ...(unapplied ? { unapplied } : {}) }));
    this.end('sandbox', `the mount is over (${reason})`, 1000);
  }

  /** Another attach took this mount's row: this relay, the older one, closes and takes nothing with it. */
  superseded(): void {
    this.mountOver('superseded', 'A newer attach took this mount over.');
  }

  /**
   * What became of this relay's mount, read from its row: the sandbox stopped, the mount ended (an unmount, the sweep,
   * the settle pass), or another attach took it. Each is told and closed with 1000; `held` runs when none is so.
   */
  private mountRowSays(held: () => void): void {
    const at = this.mountAt;
    if (!at) return held();
    void mountFate(this.deps.prisma, at.execId)
      .then((row) => {
        if (this.ended) return;
        if (!row || !(EXEC_SANDBOX_STATES as readonly string[]).includes(row.sandbox.state)) return this.stopped(row?.sandbox.stopReason ?? null);
        if (row.state !== 'RUNNING') return this.mountOver(row.state === 'EXITED' ? 'unmounted' : 'lost', row.mountEndReason);
        if (row.mountHolder !== at.holder) return this.superseded();
        held();
      })
      .catch(() => {
        if (!this.ended) held();
      });
  }

  /**
   * `ctl mount` or `ctl mount-attach` went with no word of its own. Status 2 from a `ctl` that never spoke is one
   * without the subcommand: an older base image. A `ctl mount` that exited before `mounted` refused the mount. Anything
   * else is the `pods/exec` lost under a mount its daemon may still serve: 1011, and the client reattaches.
   */
  private mountCtlGone(exitCode: number | null, why?: string): void {
    if (this.ended) return;
    if (exitCode === 2 && !this.ctlSpoke) return this.refuseOlderImage();
    const said = this.stderrTail.trim().replace(/^orbit-sandbox-init: /, '') || why || (exitCode === null ? 'no status' : `ctl exited ${exitCode}`);
    this.mountRowSays(() => {
      if (this.request.op === 'mount' && !this.mounted && exitCode !== null) return this.fail(said.slice(0, 500));
      this.send(controlMessage({ type: 'error', message: `connection to the sandbox lost; reattach to the mount (${said.slice(0, 300)})` }));
      this.end('sandbox', 'the connection to the sandbox was lost', 1011);
    });
  }

  /** The sandbox's `ctl` has no mount subcommands (plan §6.2.3): nothing was mounted, and no retry will change it. */
  private refuseOlderImage(): void {
    if (this.request.op === 'mount' && this.mountAt) this.record(() => dropMount(this.deps.prisma, this.mountAt!));
    this.send(controlMessage({ type: 'error', code: SANDBOX_MOUNT_UNSUPPORTED, status: 409, message: SANDBOX_MOUNT_UNSUPPORTED_MESSAGE }));
    this.end('sandbox', 'the base image has no mounts', 1000);
  }

  /**
   * A mounting runner's control message: its report of the directories it does not watch and, when its mount stands, that
   * the files are there (plan §6.14). A mount made for a wait that is over is unmounted here, and the runner is told so.
   */
  private mountReport(payload: Buffer): void {
    const report = parseMountReport(payload);
    const at = this.mountAt;
    const request = this.request;
    if (!report || !at || !('mountId' in request) || request.mountId === null) return;
    const mountId = request.mountId;
    this.record(async () => {
      const { lifecycle } = this.deps.runtime;
      const heard = await reportMount(this.deps.prisma, at, report, this.cloudRunnerId, this.deps.now(), lifecycle.previewMounts.on);
      if (report.standing !== true) return;
      if (heard === 'heard') return lifecycle.previewMountReported(this.sandbox.id);
      if (!(await ctlUnmount(lifecycle.kube, this.sandbox.podName!, mountId))) {
        this.deps.log.warn(`sandbox ${this.sandbox.id}: mount ${mountId} answers a wait that is over and could not be unmounted`);
        return;
      }
      await endMount(this.deps.prisma, at.execId, 'EXITED', null, this.deps.now());
      this.deps.log.log(`sandbox ${this.sandbox.id}: mount ${mountId} unmounted, it answered a wait that is over`);
      this.mountRowSays(() => undefined);
    });
  }

  // ---- mount-direct: the grant's answer, then the row held for the direct stream ---------------------------------------

  /** `ctl mount-direct`'s answer: the daemon's port, to which the run Pod's address is added (plan §6.13.3). */
  private answerDirect(out: Buffer, exitCode: number): void {
    if (this.ended) return;
    let said: { direct?: { port?: unknown }; error?: unknown } = {};
    let spoke = false;
    try {
      for (const { kind, payload } of new FrameReader().push(out)) {
        if (kind !== KIND_CONTROL) continue;
        spoke = true;
        said = JSON.parse(payload.toString('utf8')) ?? {};
      }
    } catch {
      // answered below as a failure
    }
    if (exitCode === 2 && !spoke) {
      this.send(controlMessage({ type: 'error', code: SANDBOX_MOUNT_DIRECT_UNSUPPORTED, status: 409, message: SANDBOX_MOUNT_DIRECT_UNSUPPORTED_MESSAGE }));
      this.end('sandbox', 'the base image has no direct path', 1000);
      return;
    }
    if (exitCode !== 0 || said.direct?.port !== MOUNT_DIRECT_PORT) {
      const why = typeof said.error === 'string' ? said.error : this.stderrTail.trim().replace(/^orbit-sandbox-init: /, '') || `ctl mount-direct exited ${exitCode}`;
      this.fail(`The mount's daemon did not open its direct listener: ${why.slice(0, 300)}`, 1011);
      return;
    }
    this.send(controlMessage({ type: 'direct', address: this.direct.grant!.address, port: MOUNT_DIRECT_PORT }));
  }

  /** The runner's control messages on op=mount-direct: its claim, and its reports once the socket holds the row. */
  private fromDirectClient(payload: Buffer): void {
    let control: { type?: unknown };
    try {
      control = JSON.parse(payload.toString('utf8'));
    } catch {
      return;
    }
    if (control?.type === 'direct-attached') this.claimDirect();
    else if (control?.type === 'mount-report') this.mountReport(payload);
  }

  /**
   * `direct-attached` (plan §6.13.3, step 6): the mount's row taken over for this socket, as op=mount-attach takes it,
   * but only from the attach that held it when the path was granted. A later attach keeps the row, and this socket is
   * told it was superseded. Answered `direct-held` once the row is this socket's. Any other refusal closes the socket
   * with 1011: the runner asks again, and a new grant says what became of the mount.
   */
  private claimDirect(): void {
    const { grant, sessionId } = this.direct;
    const request = this.request;
    if (request.op !== 'mount-direct' || !grant || !sessionId || this.ended || this.claiming) return;
    if (this.mountAt) {
      this.send(controlMessage({ type: 'direct-held' }));
      return;
    }
    this.claiming = true;
    this.record(async () => {
      let at: MountAttachment;
      try {
        at = await retakeMount(
          this.deps.prisma,
          { accountId: this.sandbox.accountId, sandboxId: this.sandbox.id, sessionId, mountId: request.mountId, expectHolder: grant.holder },
          this.deps.now(),
        );
      } catch (error) {
        this.claiming = false;
        if (this.ended) return;
        if (error instanceof ExecAttachRefused && error.code === SANDBOX_MOUNT_SUPERSEDED) return this.superseded();
        this.fail(`The direct path could not hold the mount: ${(error as Error).message}`, 1011);
        return;
      }
      this.claiming = false;
      if (this.ended) {
        // The socket went while the claim was recorded: the row is let go at once, as at any relay's end.
        await detachMount(this.deps.prisma, at, this.deps.now());
        return;
      }
      this.mountAt = at;
      this.direct.hold?.(this);
      this.deps.log.log(`sandbox ${this.sandbox.id}: mount ${request.mountId} went direct (attach ${at.holder})`);
      this.send(controlMessage({ type: 'direct-held' }));
    });
  }

  private answerUnmount(output: Buffer, exitCode: number, since: Date): void {
    if (this.ended) return;
    if (exitCode === 2) return this.refuseOlderImage();
    if (exitCode !== 0) {
      this.fail(this.stderrTail.trim().replace(/^orbit-sandbox-init: /, '') || `ctl unmount exited ${exitCode}`);
      return;
    }
    let unapplied: unknown[] | undefined;
    const text = output.toString('utf8').trim();
    if (text) {
      try {
        const parsed = JSON.parse(text) as { unapplied?: unknown };
        if (Array.isArray(parsed.unapplied)) unapplied = parsed.unapplied;
      } catch {
        // older or plain output
      }
    }
    const target = this.unmounting!;
    this.record(async () => {
      await unmountedMount(this.deps.prisma, target.execId, since, this.deps.now(), target.asked);
      await this.deps.runtime.lifecycle.previewMountChanged(this.sandbox.id);
    });
    this.send(controlMessage({ type: 'unmounted', id: target.mountId, ...(unapplied ? { unapplied } : {}) }));
    this.send(controlMessage({ type: 'exit', code: 0 }));
    this.end('sandbox', 'the unmount was answered', 1000);
  }

  // ---- run and attach: the supervisor's frames ---------------------------------------------------------------------

  private fromCtl(chunk: Buffer): void {
    if (this.ended) return;
    let frames: Array<{ kind: number; payload: Buffer }>;
    try {
      frames = this.reader.push(chunk);
    } catch (error) {
      this.fail(`The sandbox's supervisor answered something else: ${(error as Error).message}`, 1011);
      return;
    }
    if (this.request.op === 'adb') {
      for (const { kind, payload } of frames) {
        if (kind === KIND_STDOUT && this.commandId) {
          this.deviceOutput += payload.length;
          this.send(message(kind, payload));
        }
        else if (kind === KIND_CONTROL) {
          let ctl;
          try { ctl = JSON.parse(payload.toString('utf8')); } catch { return this.fail('Invalid device control frame.', 1002); }
          if (ctl?.type === 'started' && !this.commandId && ctl.id === this.request.id && ctl.offset === this.request.offset
              && Number.isSafeInteger(ctl.inputOffset) && ctl.inputOffset >= 0) {
            this.commandId = ctl.id;
            this.deviceOutput = this.deviceAck = ctl.offset;
          }
          else if ((ctl?.type === 'exit' || ctl?.type === 'error') && this.commandId) {
            this.exited = true;
            if (this.attachment && this.deviceAck === this.deviceOutput) {
              const at = this.attachment;
              this.record(() => this.deps.prisma.managedSandboxExec.updateMany({
                where: { id: at.execId, mountHolder: at.generation, state: 'RUNNING' },
                data: { state: ctl.type === 'exit' ? 'EXITED' : 'LOST', exitCode: ctl.type === 'exit' ? 0 : null, endedAt: this.deps.now() },
              }));
            }
            this.send(message(kind, payload));
            return this.end('sandbox', 'Android device connection ended');
          } else if (!this.commandId || ctl?.type !== 'ack') return this.fail('Unexpected device control frame.', 1002);
          this.send(message(kind, payload));
        } else return this.fail('Unexpected device frame.', 1002);
      }
      return;
    }
    if (this.mounting) return this.fromMountCtl(frames);
    for (const { kind, payload } of frames) {
      if (kind === KIND_STDOUT || kind === KIND_STDERR) {
        this.send(message(kind, payload));
        continue;
      }
      if (kind !== KIND_CONTROL) continue;
      let control: { started?: { id?: string; offset?: number }; exit?: SupervisorEnd; error?: string };
      try {
        control = JSON.parse(payload.toString('utf8'));
      } catch {
        continue;
      }
      if (control.error) {
        this.fail(control.error);
        return;
      }
      if (control.started && typeof control.started.id === 'string') {
        const id = control.started.id;
        if (this.request.op === 'run' && this.commandId === null && this.attachment) {
          this.record(() => nameExec(this.deps.prisma, this.attachment!.execId, id));
        }
        this.commandId = id;
        this.send(controlMessage({ type: 'started', id, offset: control.started.offset ?? 0 }));
      }
      if (control.exit) {
        this.exited = true;
        const end = control.exit;
        if (this.attachment) {
          const { state, exitCode } = execEndOf(end);
          this.record(() => endExec(this.deps.prisma, this.attachment!.execId, state, exitCode, this.deps.now()));
        }
        this.send(controlMessage(endMessage(end)));
        this.end('sandbox', 'the command ended', 1000);
        return;
      }
    }
  }

  // ---- the client's side -------------------------------------------------------------------------------------------

  private fromClient(data: Buffer): void {
    if (this.ended || data.length === 0) return;
    const kind = data[0];
    const payload = data.subarray(1);
    const op = this.request.op;
    if (this.android) {
      if (op === 'adb' && this.commandId) {
        if (kind === KIND_STDIN) return this.toSandbox(encodeFrame(kind, payload));
        if (kind === KIND_CONTROL) {
          try {
            const ctl = JSON.parse(payload.toString('utf8'));
            if (ctl?.type === 'ack' && Number.isSafeInteger(ctl.offset) && ctl.offset >= this.deviceAck && ctl.offset <= this.deviceOutput) {
              this.deviceAck = ctl.offset;
              return this.toSandbox(encodeFrame(kind, payload));
            }
          } catch { /* malformed control */ }
        }
      }
      return this.end('client', 'Unexpected Android frame', 1002);
    }
    if (this.directing) {
      if (kind === KIND_CONTROL) this.fromDirectClient(payload);
      return;
    }
    if (this.mounting) {
      if (kind === KIND_MOUNT) {
        this.mountTraffic.toSandbox++;
        this.mountTraffic.toSandboxBytes += payload.length;
        this.toSandbox(encodeFrame(KIND_MOUNT, payload), payload.length);
      } else if (kind === KIND_CONTROL) this.mountReport(payload);
      return;
    }
    if (op === 'run' || op === 'attach') {
      if (kind === KIND_STDIN) this.toSandbox(encodeFrame(KIND_STDIN, payload));
      else if (kind === KIND_CONTROL) {
        let control: { type?: unknown; rows?: unknown; cols?: unknown };
        try {
          control = JSON.parse(payload.toString('utf8'));
        } catch {
          return;
        }
        const ok = (n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 65535;
        if (control?.type === 'resize' && ok(control.rows) && ok(control.cols)) {
          this.toSandbox(encodeFrame(KIND_CONTROL, Buffer.from(JSON.stringify({ resize: { rows: control.rows, cols: control.cols } }))));
        }
      }
      return;
    }
    if (op !== 'tar-in' || kind !== KIND_STDIN) return;
    if (payload.length === 0) {
      this.stdinChain = this.stdinChain.then(() => {
        if (!this.ended) this.exec?.closeStdin();
      });
      return;
    }
    this.copied += payload.length;
    if (this.copied > SANDBOX_COPY_MAX_BYTES) {
      if (this.attachment) this.record(() => endExec(this.deps.prisma, this.attachment!.execId, 'KILLED', null, this.deps.now()));
      this.send(controlMessage({ type: 'error', message: `A copy is at most ${SANDBOX_COPY_MAX_BYTES / 1024 ** 3} GiB; this one was stopped there.` }));
      this.end('server', 'the copy went over its cap', 1000);
      return;
    }
    this.toSandbox(Buffer.from(payload));
  }

  /** Stdin to the sandbox in order, the client paused while too much waits. `mountBytes`: the kind-4 payload in it. */
  private toSandbox(bytes: Buffer, mountBytes = 0): void {
    this.stdinQueued += bytes.length;
    if (!this.clientPaused && this.stdinQueued > STDIN_PAUSE_ABOVE) {
      this.clientPaused = true;
      this.held.clientSince = Date.now();
      this.ws?.pause();
    }
    this.stdinChain = this.stdinChain
      .then(async () => {
        if (this.ended || !this.exec) return;
        await this.exec.write(bytes);
        this.mountTaken += mountBytes;
      })
      .catch(() => { if (this.request.op === 'adb') this.end('server', 'Android relay write failed', 1011); })
      .finally(() => {
        this.stdinQueued -= bytes.length;
        if (this.clientPaused && this.stdinQueued <= RESUME_BELOW) {
          this.clientPaused = false;
          this.held.client += Date.now() - this.held.clientSince;
          this.ws?.resume();
        }
      });
  }

  // ---- copies and kill ---------------------------------------------------------------------------------------------

  private copyOut(chunk: Buffer): void {
    if (this.ended) return;
    this.copied += chunk.length;
    if (this.request.op === 'emu-screenshot') {
      if (this.copied > (32 << 20)) return this.fail(`${this.machine ? 'The ' : ''}${this.system} capture exceeds 32 MiB.`);
      for (let at = 0; at < chunk.length; at += MAX_FRAME) this.send(message(KIND_STDOUT, chunk.subarray(at, at + MAX_FRAME)));
      return;
    }
    if (this.copied > SANDBOX_COPY_MAX_BYTES) {
      if (this.attachment) this.record(() => endExec(this.deps.prisma, this.attachment!.execId, 'KILLED', null, this.deps.now()));
      this.send(controlMessage({ type: 'error', message: `A copy is at most ${SANDBOX_COPY_MAX_BYTES / 1024 ** 3} GiB; this one was stopped there.` }));
      this.end('server', 'the copy went over its cap', 1000);
      return;
    }
    this.send(message(KIND_STDOUT, chunk));
  }

  private answerKill(out: Buffer, exitCode: number): void {
    if (this.ended) return;
    if (exitCode !== 0 && exitCode !== 1) {
      this.fail(this.stderrTail.trim().replace(/^orbit-sandbox-init: /, '') || `ctl kill exited ${exitCode}`);
      return;
    }
    let answer: { processes?: number; left?: number } = {};
    try {
      answer = JSON.parse(out.toString('utf8'));
    } catch {
      // answered below with what there is
    }
    this.send(controlMessage({ type: 'kill', processes: answer.processes ?? 0, left: answer.left ?? 0 }));
    this.send(controlMessage({ type: 'exit', code: exitCode }));
    this.end('sandbox', 'the kill was answered', 1000);
  }

  // ---- both ways ---------------------------------------------------------------------------------------------------

  /** To the client, the sandbox's side paused while too much waits for a slow client. */
  private send(data: Buffer): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WS_OPEN) return;
    this.unsent += data.length;
    if (!this.sandboxPaused && this.unsent > PAUSE_ABOVE && this.exec) {
      this.sandboxPaused = true;
      this.held.sandboxSince = Date.now();
      this.exec.pause();
    }
    ws.send(data, { binary: true }, () => {
      this.unsent -= data.length;
      if (this.sandboxPaused && this.unsent <= RESUME_BELOW) {
        this.sandboxPaused = false;
        this.held.sandbox += Date.now() - this.held.sandboxSince;
        this.exec?.resume();
      }
    });
  }

  /** How long a side has waited on the other so far, a pause still on included. */
  private heldMs(side: 'client' | 'sandbox'): number {
    const on = side === 'client' ? this.clientPaused : this.sandboxPaused;
    const since = side === 'client' ? this.held.clientSince : this.held.sandboxSince;
    return this.held[side] + (on ? Date.now() - since : 0);
  }

  /** Every EXEC_HEARTBEAT_MS: the client's ping, the row's beat, and whether the sandbox still runs. */
  private beat(): void {
    if (this.ended || !this.ws) return;
    if (!this.alive) {
      this.ws.terminate();
      return;
    }
    this.alive = false;
    this.ws.ping();
    if (this.mountAt) {
      const at = this.mountAt;
      this.record(async () => {
        if (!(await beatMount(this.deps.prisma, at, this.deps.now()))) this.mountRowSays(() => undefined);
      });
    } else if (this.attachment) this.record(() => beatExec(this.deps.prisma, this.attachment!, this.deps.now()));
    if (this.request.op === 'emu-reset') return;
    void this.deps.prisma.managedSandbox
      .findUnique({ where: { id: this.sandbox.id }, select: { state: true, stopReason: true, failure: true } })
      .then((row) => {
        if (this.ended || (row && (EXEC_SANDBOX_STATES as readonly string[]).includes(row.state))) return;
        // Close on stop (§8): the supervisor ends every command as its Pod goes.
        this.stopped(row?.stopReason ?? null, row?.failure ?? null);
      })
      .catch(() => undefined);
  }

  /**
   * Ends the relay, once. The `pods/exec` is closed with its stdin first, so the supervisor detaches this client at
   * once and keeps the command for a later attach; the socket is closed with `wsCode` unless the client closed it.
   */
  end(by: 'client' | 'sandbox' | 'server', why: string, wsCode = 1000, reason?: string): void {
    if (this.ended) return;
    this.ended = true;
    this.markOpened();
    if (this.timer) clearInterval(this.timer);
    const exec = this.exec;
    if (exec) {
      // Run and attach: the supervisor reads the end of its stdin as this client leaving. A copy's stdin is never
      // closed here: a tar cut short must not read as a whole one.
      if ((this.request.op === 'adb' || this.request.op === 'run' || this.request.op === 'attach' || this.mounting) && !this.exited) {
        try {
          exec.closeStdin();
        } catch {
          // opened without stdin
        }
      }
      exec.resume();
      exec.close();
    }
    if (this.mountAt) {
      const at = this.mountAt;
      this.record(() => detachMount(this.deps.prisma, at, this.deps.now()));
    } else if (this.attachment) {
      const at = this.attachment;
      // A copy the client abandoned ends with it: its helper reads EOF or a closed pipe.
      if (by !== 'sandbox' && (this.request.op === 'tar-in' || this.request.op === 'tar-out' || this.request.op === 'emu-screenshot')) {
        this.record(() => endExec(this.deps.prisma, at.execId, 'LOST', null, this.deps.now()));
      }
      this.record(() => detachExec(this.deps.prisma, at, this.deps.now()));
    }
    const ws = this.ws;
    if (ws && ws.readyState === WS_OPEN) ws.close(wsCode, (reason ?? why).slice(0, 120));
    this.onEnd(this);
    this.deps.log.log(
      `sandbox ${this.sandbox.id}: ${this.request.op}${this.commandId ? ` of command ${this.commandId}` : ''} ended by the ${by} ` +
        `after ${Math.round((Date.now() - this.began) / 1000)} s: ${why}` +
        (this.mounting
          ? `; ${this.mountTraffic.toSandbox} mount messages (${this.mountTraffic.toSandboxBytes} bytes) to the sandbox, ` +
            `${this.mountTraffic.toClient} (${this.mountTraffic.toClientBytes} bytes) from it; ` +
            `the sandbox took ${this.mountTaken} bytes; the client waited ${this.heldMs('client')} ms on the sandbox, ` +
            `the sandbox ${this.heldMs('sandbox')} ms on the client`
          : ''),
    );
  }
}

@Injectable()
export class SandboxExecService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('SandboxExec');
  private readonly relays = new Set<ExecRelay>();
  /** The relay this process holds on each mount's row, by the row's id: a reattach here closes the one it replaces. */
  private readonly mountRelays = new Map<string, ExecRelay>();
  private wss: WsServer | null = null;
  private unroute: (() => void) | null = null;
  private settleTimer?: ReturnType<typeof setInterval>;
  private settling = false;
  private stopping = false;
  /** The copies a stop is letting finish (beginCopyDrain), and the promise that resolves once they have. */
  private readonly drainingCopies = new Set<ExecRelay>();
  private copyDrained: Promise<void> | null = null;
  private finishCopyDrain: (() => void) | null = null;
  private readonly deps: SandboxExecDeps | null;

  constructor(
    private readonly adapterHost: HttpAdapterHost,
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly control: SandboxControl,
    @Optional() @Inject(SANDBOX_RUNTIME) runtime: SandboxRuntime | null,
    @Optional() private readonly disabled?: DisabledAccounts,
  ) {
    // The runtime exists with the switch off too, for the sweep's stops and purges (sandbox-worker.ts): off is `enabled`.
    this.deps = runtime?.enabled ? { prisma, runtime, log: this.log, now: () => new Date() } : null;
  }

  onApplicationBootstrap(): void {
    // Off means absent (§3): no route, so an upgrade on this path is one the apiserver does not have.
    if (!this.deps) return;
    const server = this.adapterHost.httpAdapter?.getHttpServer() as Server | undefined;
    if (!server) return;
    this.wss = new WebSocketServer(EXEC_WS_OPTIONS);
    this.unroute = routeUpgrades(server, (pathname) => ROUTE.test(pathname), this.onUpgrade);
    // A deploy: every command's socket closes with 1012 and its command runs on; the client reattaches on
    // another apiserver. A copy in flight is drained instead (beginCopyDrain).
    new Subject<void>().pipe(untilStopping()).subscribe({ complete: () => this.beginCopyDrain() });
    this.settleTimer = setInterval(() => void this.settle(), SETTLE_MS);
    this.settleTimer.unref?.();
  }

  async onModuleDestroy(): Promise<void> {
    // The drain began when the streams ended; the hooks wait out what is left of it, so a copy that would
    // finish in time is not cut by the module closing. COPY_DRAIN_MS bounds the wait.
    if (this.copyDrained) await this.copyDrained;
    this.endAll();
    if (this.settleTimer) clearInterval(this.settleTimer);
    this.unroute?.();
    this.wss?.close();
  }

  /** How many relays this process holds, for the specs. */
  openCount(): number {
    return this.relays.size;
  }

  /**
   * A deploy (the streams ending, graceful-stop.ts step 2): every command's socket closes with 1012 and its
   * client reattaches on another apiserver, as before. A copy cannot reattach — its tar would start over — so
   * one in flight is let to finish, up to COPY_DRAIN_MS, and only then closed with 1012 and "retry the copy",
   * which a runner's seed copy does (src/runner-go/sandbox_seed.go). onModuleDestroy waits out the drain.
   */
  private beginCopyDrain(): void {
    this.stopping = true;
    const copies: ExecRelay[] = [];
    for (const relay of [...this.relays]) {
      if (relay.copying) copies.push(relay);
      else relay.end('server', 'the apiserver is stopping', 1012, 'The apiserver is stopping: reattach');
    }
    if (copies.length === 0) return;
    this.log.log(`a deploy: ${copies.length} sandbox ${copies.length === 1 ? 'copy is' : 'copies are'} in flight; they finish, up to ${Math.round(COPY_DRAIN_MS / 1000)} s`);
    for (const relay of copies) this.drainingCopies.add(relay);
    this.copyDrained = new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        for (const relay of copies) {
          relay.end('server', 'the apiserver is stopping', 1012, 'The apiserver is stopping: retry the copy');
        }
        resolve();
      }, COPY_DRAIN_MS);
      timer.unref?.();
      this.finishCopyDrain = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }

  /** A relay that ended during the drain: the drain is done once every copy it held has ended. */
  private copyEnded(relay: ExecRelay): void {
    if (this.drainingCopies.delete(relay) && this.drainingCopies.size === 0) this.finishCopyDrain?.();
  }

  /** Closes every socket with 1012, leaving the commands running, and waits a little for the rows' last writes. */
  private endAll(): Promise<void> {
    this.stopping = true;
    const writes: Promise<unknown>[] = [];
    for (const relay of [...this.relays]) {
      relay.end('server', 'the apiserver is stopping', 1012, 'The apiserver is stopping: reattach');
      writes.push(...relay.writes);
    }
    // Nothing held, nothing to wait for: with the switch off this still runs on every shutdown, and a
    // timer started here is a timer the managed-runner tripwire reads as the feature being on.
    if (writes.length === 0) return Promise.resolve();
    const all = Promise.allSettled(writes).then(() => undefined);
    return Promise.race([all, new Promise<void>((resolve) => setTimeout(resolve, DRAIN_WRITES_MS).unref())]);
  }

  private readonly onUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const url = new URL(req.url ?? '/', 'http://apiserver');
    const route = ROUTE.exec(url.pathname);
    if (!route) {
      answerUpgrade(socket, 404, `Cannot upgrade ${url.pathname}`);
      return;
    }
    this.open(req, socket, head, route[1], url).catch((error: unknown) => {
      if (error instanceof Refusal) return answerUpgrade(socket, error.status, error.body);
      if (error instanceof HttpException) {
        const body = error.getResponse();
        return answerUpgrade(socket, error.getStatus(), typeof body === 'string' ? body : (body as Record<string, unknown>));
      }
      this.log.error(`a sandbox exec could not be opened: ${(error as Error)?.message ?? error}`);
      answerUpgrade(socket, 500, 'The sandbox exec could not be opened');
    });
  };

  private async open(req: IncomingMessage, socket: Duplex, head: Buffer, rawId: string, url: URL): Promise<void> {
    const deps = this.deps!;
    if (this.stopping) throw new Refusal(503, 'The apiserver is stopping: try again');
    if ((req.method ?? 'GET') !== 'GET') throw new Refusal(405, 'A sandbox exec is opened with GET');
    let request: ExecRequest;
    try {
      request = parseExecQuery(url.searchParams);
    } catch (error) {
      if (error instanceof ExecQueryRefused) throw new Refusal(400, { code: error.code, message: error.message });
      throw error;
    }
    const caller = await this.authenticate(req, url);
    let sandboxId: string;
    try {
      sandboxId = toUuid(decodeURIComponent(rawId));
    } catch {
      throw new Refusal(404, 'sandbox not found');
    }
    const sandbox = await this.prisma.managedSandbox.findFirst({
      where: { id: sandboxId, accountId: caller.accountId, deploymentId: deps.runtime.lifecycle.deploymentId, state: { not: 'PURGED' } },
    });
    if (!sandbox) throw new Refusal(404, 'sandbox not found');
    if (caller.sessionId !== null) await this.control.refuseLandingShellStepSandbox({ id: caller.sessionId }, caller.accountId, sandbox.id);
    const landingStepMount = caller.sessionId === null && caller.via === 'runner' && isLandingShellStepSandbox(sandbox);
    // The kind/op matrix (docs/windows-sandbox-design.md §7), enforced before anything is dispatched; then the
    // request's paths against the row's kind.
    const refusedKind = execKindRefusal(request.op, sandbox.kind);
    if (refusedKind) throw new Refusal(400, refusedKind);
    try {
      checkExecPaths(request, sandbox.kind);
      if ((sandbox.kind === 'WINDOWS' || sandbox.kind === 'MACOS') && request.op === 'run' && runRecordOf(sandbox.kind, request, imageEnvOf(sandbox)).length > WINDOWS_RUN_RECORD_MAX) {
        throw new ExecQueryRefused(SANDBOX_EXEC_BAD_REQUEST, 'The command is too long.');
      }
    } catch (error) {
      if (error instanceof ExecQueryRefused) throw new Refusal(400, { code: error.code, message: error.message });
      throw error;
    }
    // An unmount that names no mount is one somebody asked for: the preview no longer wants its session's files, also
    // when the sandbox is stopped, waking or has no mount yet (plan §6.14), so it counts before any refusal below.
    const unmountAskedFor = request.op === 'unmount' && request.mountId === null;
    if (unmountAskedFor) await unmountAsked(this.prisma, caller.accountId, sandboxId);
    if (request.op !== 'emu-reset' && (!(EXEC_SANDBOX_STATES as readonly string[]).includes(sandbox.state) || !sandbox.podName)) {
      // A queued sandbox says why it takes none (§16.1): it is waiting for room, not broken.
      const message = sandbox.state === 'QUEUED' ? queuedNotRunning(sandbox, await planEndedFor(this.prisma, sandbox.accountId, sandbox.allowanceHold)) : `The sandbox is ${sandbox.state}: only a running sandbox takes commands.`;
      throw new Refusal(409, { code: 'SANDBOX_NOT_RUNNING', message, state: sandbox.state });
    }

    // A kill and an unmount are queries, not attachments: neither counts against the cap nor makes a row.
    let attachment: ExecAttachment | MountAttachment | null = null;
    let unmounting: { execId: string; mountId: string; asked: boolean } | null = null;
    let resetRow: string | null = null;
    let direct: RelayDirect = {};
    try {
      if (request.op === 'emu-reset') {
        const reset = await deps.runtime.lifecycle.beginReset(caller.accountId, sandboxId, caller.sessionId, request.id);
        resetRow = reset.id;
      } else if (request.op === 'adb') {
        attachment = await attachAdb(this.prisma, sandboxId, caller.accountId, caller.sessionId, request.id, request.resume, deps.now());
      } else if (request.op === 'mount') {
        // A mount shows the checkout of the session that asks (plan §6.2.3): the owner's own path has none to show. The
        // one mount without a session is a landing SHELL step's (agent-first-landing.md §6.4.1, `tree: "mount"`): the
        // runner that claimed the step serves the candidate's checkout into the step's own sandbox.
        if (caller.sessionId === null && !landingStepMount) {
          throw new ExecAttachRefused(403, SANDBOX_MOUNT_NEEDS_SESSION, 'Only a session mounts its worktree in a sandbox, through the runner that hosts it. Your own terminal has no session, so it cannot mount.');
        }
        await this.settleUnheldMount(sandbox);
        attachment = await takeMount(
          this.prisma,
          { accountId: caller.accountId, sandboxId, sessionId: caller.sessionId, mountId: request.mountId, mode: request.readOnly ? 'READ_ONLY' : 'READ_WRITE' },
          deps.now(),
        );
      } else if (request.op === 'mount-attach') {
        attachment = await retakeMount(
          this.prisma,
          { accountId: caller.accountId, sandboxId, sessionId: caller.sessionId, mountId: request.mountId, sessionless: landingStepMount },
          deps.now(),
        );
      } else if (request.op === 'mount-direct') {
        // Setup and authorization only (plan §6.13.3): the peer policy is written here, before the daemon is asked.
        const lifecycle = deps.runtime.lifecycle;
        const grant = await grantMountDirect(this.prisma, lifecycle.kube, {
          on: lifecycle.sandbox.mountDirect === true,
          sandbox: { id: sandboxId, deploymentId: sandbox.deploymentId, podName: sandbox.podName! },
          mountId: request.mountId,
          sessionId: caller.sessionId,
          cloudRunnerId: await directPeer(this.prisma, caller.managedRunner, lifecycle.runners),
          runnerNamespace: lifecycle.runners.namespace,
        });
        direct = {
          grant,
          sessionId: caller.sessionId!,
          // The claim took the row: a relay of this process that held it closes now, as a reattach's would.
          hold: (r) => {
            const held = this.mountRelays.get(grant.execId);
            if (held && held !== r) held.superseded();
            this.mountRelays.set(grant.execId, r);
          },
        };
      } else if (request.op === 'unmount') {
        unmounting = { ...(await mountToUnmount(this.prisma, sandboxId, request.mountId)), asked: unmountAskedFor };
        request = { op: 'unmount', mountId: unmounting.mountId };
      } else if (request.op !== 'kill') {
        attachment = await attachExec(
          this.prisma,
          {
            accountId: caller.accountId,
            sandboxId,
            sessionId: caller.sessionId,
            tty: request.op === 'run' ? request.tty : false,
            ...(request.op === 'attach' ? { commandId: request.commandId } : {}),
          },
          deps.now(),
        );
      }
    } catch (error) {
      if (error instanceof ExecAttachRefused) throw new Refusal(error.status, { code: error.code, message: error.message, ...error.more });
      throw error;
    }
    const relaying = request.op === 'mount' || request.op === 'mount-attach';
    const mountRow = relaying ? attachment!.execId : direct.grant?.execId ?? null;
    // A mount's `mounted`, and a reattach's `attached`, offer the direct path to a Cloud runner it reaches while the
    // profile's switch is on (§6.13.7). Its claim needs a session, so a landing step's mount stays on the relay.
    if (relaying && caller.sessionId !== null && deps.runtime.lifecycle.sandbox.mountDirect === true) {
      direct = { offer: (await directPeer(this.prisma, caller.managedRunner, deps.runtime.lifecycle.runners)) !== null };
    }
    const relay = new ExecRelay(deps, sandbox, request, attachment, (r) => {
      this.relays.delete(r);
      this.copyEnded(r);
      if (mountRow !== null && this.mountRelays.get(mountRow) === r) this.mountRelays.delete(mountRow);
    }, unmounting, resetRow, direct, caller.cloudRunnerId);
    if (!socket.writable || this.stopping) {
      relay.end('client', 'the client left before the socket opened');
      socket.destroy();
      return;
    }
    this.relays.add(relay);
    if (relaying && mountRow !== null) {
      // The reattach took the row over (§6.5): the relay it replaced, when it is this process's, closes now. Another
      // apiserver's finds out at its next beat, or sooner, when the daemon drops its stream.
      this.mountRelays.get(mountRow)?.superseded();
      this.mountRelays.set(mountRow, relay);
    }
    this.wss!.handleUpgrade(req, socket, head, (ws) => void relay.start(ws));
  }

  /**
   * Before a mount is taken: a RUNNING mount row that no relay holds is brought in line with the supervisor now, not
   * at the next settle pass, so a mount whose daemon is gone (past the reattach limit, or killed) does not refuse its
   * own replacement for a minute. One whose daemon still serves stays, and the mount is refused as the row says.
   */
  private async settleUnheldMount(sandbox: Pick<ManagedSandbox, 'id' | 'podName'>): Promise<void> {
    const now = this.deps!.now();
    const row = await unheldMount(this.prisma, sandbox.id, now);
    if (!row || !sandbox.podName) return;
    const status = await this.supervisorStatus(sandbox.podName);
    if (!status) return;
    const outcome = await settleMount(this.prisma, row, status.mounts, now, (id) => ctlUnmount(this.deps!.runtime.lifecycle.kube, sandbox.podName!, id));
    if (outcome !== 'unchanged') this.log.log(`sandbox ${sandbox.id}: mount row ${row.id} settled before a new mount (${outcome})`);
    if (outcome === 'lost') void this.deps!.runtime.lifecycle.previewMountChanged(sandbox.id);
  }

  /** The caller: a runner credential with its session rule, or the owner's web login. */
  private async authenticate(req: IncomingMessage, url: URL): Promise<ExecCaller> {
    const webToken = url.searchParams.get('access_token');
    if (webToken !== null) return { accountId: await this.webLogin(webToken), sessionId: null, via: 'web', managedRunner: null, cloudRunnerId: null };
    const header = req.headers['authorization'];
    const token = typeof header === 'string' && header.startsWith('Bearer ') ? header.slice('Bearer '.length) : req.headers['x-runner-token'];
    if (typeof token !== 'string' || token === '') throw new UnauthorizedException('missing runner token');
    if (token.startsWith(PAT_PREFIX) || isDriveMountToken(token)) {
      throw new UnauthorizedException('A sandbox exec needs a runner credential or your web login');
    }
    const found = await this.prisma.runner.findFirst({ where: { tokenHash: sha256(token) }, include: RUNNER_OWNER_STATE });
    if (!found) throw new UnauthorizedException('invalid runner token');
    const runner = admitRunner(found);
    const instance = await authorizeManagedRunnerInstance(this.prisma, runner.id, req.headers);
    const sessionHeader = req.headers['x-orbit-session-id'];
    const session = await this.control.callingSession({
      accountId: runner.ownerId,
      runnerId: runner.id,
      sessionHeader: typeof sessionHeader === 'string' ? sessionHeader : undefined,
    });
    return { accountId: runner.ownerId, sessionId: session?.id ?? null, via: 'runner', managedRunner: instance?.mappingId ?? null, cloudRunnerId: instance ? runner.id : null };
  }

  /** The owner's account, from a web login's access token, as the browser viewer takes it. */
  private async webLogin(token: string): Promise<string> {
    const refuse = () => new Refusal(401, 'A sandbox exec needs a runner credential or your web login');
    if (!token || token.startsWith(PAT_PREFIX)) throw refuse();
    let payload: { sub?: unknown };
    try {
      payload = await this.jwt.verifyAsync(token);
    } catch {
      throw refuse();
    }
    if (typeof payload.sub !== 'string') throw refuse();
    if (this.disabled?.has(payload.sub)) throw new Refusal(401, 'account disabled');
    return payload.sub;
  }

  /**
   * The settle pass: the rows of running sandboxes that no live relay holds, against each sandbox's `ctl status`.
   * Every write matches only a row still unheld, so two apiservers' passes, or a client reattaching meanwhile, agree.
   */
  async settle(): Promise<void> {
    const deps = this.deps;
    if (!deps || this.settling || this.stopping) return;
    await timeLoopTick('sandbox_exec_settle', (tick) => this.settleUnheld(deps, tick));
  }

  private async settleUnheld(deps: SandboxExecDeps, tick: LoopTick): Promise<void> {
    this.settling = true;
    try {
      const now = deps.now();
      const rows = await unheldExecs(this.prisma, deps.runtime.lifecycle.deploymentId, now);
      tick.handled(rows.length);
      const bySandbox = new Map<string, typeof rows>();
      for (const row of rows) bySandbox.set(row.sandboxId, [...(bySandbox.get(row.sandboxId) ?? []), row]);
      for (const [sandboxId, held] of bySandbox) {
        const pod = held[0].sandbox.podName;
        if (!pod) continue;
        const status = await this.supervisorStatus(pod);
        if (!status) continue;
        for (const row of held) {
          // A mount is read against the supervisor's mounts, never its commands (plan §6.6.3).
          const outcome = row.mountMode
            ? await settleMount(this.prisma, row, status.mounts, now, (id) => ctlUnmount(deps.runtime.lifecycle.kube, pod, id))
            : await settleExec(this.prisma, row, status.commands, now);
          if (outcome !== 'unchanged') this.log.log(`sandbox ${sandboxId}: ${row.mountMode ? 'mount' : 'exec'} row ${row.id} settled (${outcome})`);
          if (row.mountMode && outcome === 'lost') void deps.runtime.lifecycle.previewMountChanged(sandboxId);
        }
      }
      // A mount's peer policy outlives the mount only until here (plan §6.13.6); a stop takes it with the run Pod.
      const lifecycle = deps.runtime.lifecycle;
      if (lifecycle.sandbox.mountDirect) {
        for (const stale of await staleMountPeerPolicies(this.prisma, lifecycle.kube, lifecycle.deploymentId)) {
          await lifecycle.kube.networkPolicies.delete(stale.metadata.name, stale.metadata.uid ? { uid: stale.metadata.uid } : undefined);
          this.log.log(`deleted ${stale.metadata.name}: its sandbox has no running mount`);
        }
      }
    } catch (error) {
      tick.failed();
      this.log.warn(`the sandbox exec settle pass failed: ${(error as Error).message}`);
    } finally {
      this.settling = false;
    }
  }

  /** The supervisor's commands, by id, and its mounts, from `ctl status`; null when it cannot be asked now. */
  private async supervisorStatus(pod: string): Promise<{ commands: Map<string, SupervisorCommand>; mounts: SupervisorMount[] } | null> {
    const out: Buffer[] = [];
    let exec: KubeExec;
    try {
      exec = await this.deps!.runtime.lifecycle.kube.exec(pod, { command: [SANDBOX_INIT, 'ctl', 'status'], onStdout: (chunk) => out.push(chunk) });
    } catch {
      return null;
    }
    const timer = setTimeout(() => exec.close(), CTL_QUERY_TIMEOUT_MS);
    timer.unref?.();
    try {
      const { exitCode } = await exec.done;
      if (exitCode !== 0) return null;
      const status = JSON.parse(Buffer.concat(out).toString('utf8')) as { commands?: SupervisorCommand[]; mounts?: unknown };
      return { commands: new Map((status.commands ?? []).map((c) => [c.id, c])), mounts: supervisorMounts(status) };
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** The exec WebSocket's route; it listens only while sandboxes are on. */
@Module({
  imports: [AuthModule],
  providers: [SandboxExecService],
})
export class SandboxExecModule {}
