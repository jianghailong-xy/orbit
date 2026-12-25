import { SANDBOX_INIT, WINDOWS_INIT } from './managed-sandbox-pods';
import { isWindowsSandboxPath, WINDOWS_PATH_MESSAGE } from './windows-sandbox-path';

/**
 * The sandbox exec WebSocket's protocol, v=1 (docs/sandbox-design.md §8), and the supervisor's frames it is
 * translated from (src/sandbox-init/protocol.go).
 *
 * `GET /api/sandboxes/:id/exec?v=1&…` upgrades to a WebSocket whose binary messages each start with one byte that
 * says what the rest is:
 *
 *   0  stdin    client → apiserver  bytes for the command's stdin; an empty one closes it (no effect on a terminal)
 *   1  stdout   apiserver → client  one record of the command's output
 *   2  stderr   apiserver → client  one record of the command's output
 *   3  control  both ways           one JSON object, by `type`:
 *        client:  {"type":"resize","rows":R,"cols":C}
 *        server:  {"type":"started","id":ID,"offset":N}       the command's id, and where this client's output starts
 *                 {"type":"exit","code":C}                     it ended with C (128+N for signal N)
 *                 {"type":"killed","reason":R,"code":C,"message":M}   it was killed: R is KILLED (ctl kill, bg_kill),
 *                     KILLED_UNATTACHED (no client for 10 minutes) or SANDBOX_STOPPED; C is what the CLI exits with
 *                 {"type":"kill","processes":N,"left":N}       the answer to op=kill, before its exit
 *                 {"type":"error","message":M}                 refused or failed; M is English for a person
 *   4  mount    both ways           one fragment of a worktree mount's message (contracts/sandbox-mount/v1), carried
 *                                    as it came and never read; only on op=mount and op=mount-attach (below)
 *
 * Output offsets: a run's or attach's stdout and stderr messages are the supervisor's output records, one each, never
 * split or joined, so a client that has written every record up to some point holds offset
 * `started.offset + Σ (5 + payload length)` over the stdout and stderr messages it got. Control messages count for
 * nothing. It reattaches with `op=attach&id=ID&offset=N` and gets the record after N.
 *
 * How the socket closes says what the client does next: 1000 after an exit, a kill or an error is the end; 1011 (the
 * connection to the sandbox was lost) and 1012 (the apiserver is stopping, as in a deploy) mean reattach, from the
 * offset, on whichever apiserver answers next. A copy cannot reattach, so a stopping apiserver lets one in flight
 * finish first, up to COPY_DRAIN_MS, and only then closes it 1012 with "retry the copy": the copy starts over.
 *
 * Query, every op: `v=1` (anything else is refused with the release that speaks this one), `op` (default run).
 *   run      `argv` once per word (none: a login shell, in /work when it exists), `tty=1` with `rows` and `cols`,
 *            `cwd` (default the image's working directory, else /), `term` (TERM under a terminal)
 *   attach   `id`, `offset` (default 0)
 *   kill     `id`
 *   tar-in   `path`: the tar comes as stdin messages, ended by an empty one; at most SANDBOX_COPY_MAX_BYTES
 *   tar-out  `path`: the tar goes as stdout messages, at most SANDBOX_COPY_MAX_BYTES, then the exit
 *
 * `cwd` and `path` are checked once the row's kind is known (checkExecPaths): absolute POSIX paths for Linux, and
 * drive-absolute paths (`C:\…` or `C:/…`) for Windows (docs/windows-sandbox-design.md §7).
 *
 * A worktree mount (docs/sandbox-worktree-mount-plan.md §6.2.3, §6.3.1, §6.5, §6.6.3) rides the same socket:
 *   mount         `id` (the mount's id: 32 lowercase hexadecimal digits, 128 random bits the runner chose), `mode`
 *                 (`read-write`, the default, or `read-only`). Only a session, through the runner that hosts it; the
 *                 owner's own path is refused. One live mount per sandbox: 409 SANDBOX_MOUNT_EXISTS names the session
 *                 that holds it, with its `mountId` and `mode`.
 *   mount-attach  `id`: the mounting session's reattach. It takes the place of the mount's own attachment and never
 *                 adds one; the relay it replaced is closed with 1000 and {"type":"end","reason":"superseded"}.
 *   unmount       `id`, or none for the sandbox's live mount: any session of the account, or the owner. A query, as
 *                 kill is: answered {"type":"unmounted","id":ID} and then its exit.
 *   mount-direct  `id`: the mounting session's direct path (plan §6.13), on a Cloud runner whose `mounted` said
 *                 `"direct":true`. A control socket, kind 3 both ways and never kind 4 (sandbox-mount-direct.ts):
 *        server:  {"type":"direct","address":A,"port":P}       the daemon listens there for this mount's runner
 *                 {"type":"direct-held"}                       the answer to `direct-attached`: the row is this socket's
 *                 {"type":"end",…}                             as on mount: the mount is over, or `superseded`
 *                 {"type":"error","code":C,"status":409,"message":M}   C SANDBOX_MOUNT_DIRECT_UNSUPPORTED for an older
 *                     base image; the mount stays on the relay
 *                 {"type":"error","message":M}                 no code: the apiserver's own failure (the daemon not
 *                     asked, a claim not recorded), then a close with 1011; the client may ask again
 *        client:  {"type":"direct-attached"}                   the mount's stream is direct: hold its row
 *                 {"type":"mount-report","unwatched":N}       as on mount, while the socket holds the row
 * On mount and mount-attach the client and the sandbox exchange kind-4 messages only, one fragment each, at most
 * MAX_FRAME bytes after the kind byte. Control messages there:
 *        client:  {"type":"mount-report","unwatched":N}       directories the runner does not watch; kept for the list
 *        server:  {"type":"mounted",…}                        the supervisor's word that the tree is loaded
 *                 {"type":"end","reason":R,"message":M}       the mount is over: R is `unmounted`, `superseded`,
 *                     SANDBOX_STOPPED, or the supervisor's own word for a mount that ended by itself
 *                 {"type":"error","code":C,"message":M}       refused or failed; C is SANDBOX_MOUNT_UNSUPPORTED for a
 *                     sandbox whose base image has no mounts
 * 1000 after `end` or an `error` on op=mount means the mount is over: no reattach. 1011 and 1012 mean reattach with
 * op=mount-attach; an `error` on op=mount-attach closes with 1011, since it says nothing of the mount itself.
 *
 * What the relay reads of the supervisor's control frames on `ctl mount` and `ctl mount-attach` (src/sandbox-init):
 * {"mounted":{…}} once the tree is loaded; {"end":{"reason":R,"message":M}} when the mount is over, R `unmounted` for
 * one that was unmounted and anything else for one that ended by itself; {"error":M} for a call that failed. An exit
 * with status 2 and no control frame is a `ctl` without the subcommand: an older base image.
 */

export const SANDBOX_EXEC_PROTOCOL = '1';
/**
 * The runner release whose `orbit sandbox` speaks SANDBOX_EXEC_PROTOCOL, named in the refusal of any other version
 * (§8): the first tag containing the T14 CLI commit 684f6fd4bb.
 */
export const SANDBOX_EXEC_RELEASE = '0.1.261-beta.136';
/** The first runner release whose sandbox_create sends `purpose`, named in the refusal of an older runner: the first tag containing 39b4998dda. */
export const SANDBOX_PURPOSE_RELEASE = '0.1.261-beta.145';
export const SANDBOX_EXEC_VERSION_REFUSED = 'SANDBOX_EXEC_VERSION';
export const SANDBOX_EXEC_BAD_REQUEST = 'SANDBOX_EXEC_BAD_REQUEST';

export type SandboxKind = 'LINUX' | 'ANDROID' | 'WINDOWS' | 'MACOS';

/**
 * Which kinds take which operation (docs/windows-sandbox-design.md §7), and the refusal of the rest: HTTP 400 with
 * the operation and an English message. Linux keeps SANDBOX_ANDROID_REQUIRED for a screenshot or a reset, so an older
 * runner still reads it; only its message names Windows and macOS too. macOS takes what Windows takes
 * (docs/macos-sandbox-plan.md §4).
 */
export function execKindRefusal(op: ExecRequest['op'], kind: SandboxKind): { code: string; operation: string; message: string } | null {
  const mount = op === 'mount' || op === 'mount-attach' || op === 'mount-direct' || op === 'unmount';
  if (op === 'adb') {
    if (kind === 'ANDROID') return null;
    if (kind === 'MACOS') return { code: 'SANDBOX_MACOS_ACTION_UNSUPPORTED', operation: op, message: 'This sandbox runs macOS. Use orbit sandbox exec.' };
    return kind === 'WINDOWS'
      ? { code: 'SANDBOX_WINDOWS_ACTION_UNSUPPORTED', operation: op, message: 'This sandbox runs Windows. Use orbit sandbox exec.' }
      : { code: 'SANDBOX_ANDROID_REQUIRED', operation: op, message: 'This operation requires an Android device.' };
  }
  if (op === 'emu-screenshot' || op === 'emu-reset') {
    if (kind !== 'LINUX') return null;
    return { code: 'SANDBOX_ANDROID_REQUIRED', operation: op, message: 'This operation requires an Android, Windows or macOS sandbox.' };
  }
  if (kind === 'ANDROID') {
    const message = mount ? 'Worktree mounts require a Linux sandbox.'
      : op.startsWith('tar-') ? 'Sandbox copy requires Linux. Use adb push or adb pull for Android files.'
      : 'This device takes adb commands. Run adb on the runner.';
    return { code: 'SANDBOX_ANDROID_ACTION_UNSUPPORTED', operation: op, message };
  }
  if ((kind === 'WINDOWS' || kind === 'MACOS') && mount) {
    return { code: `SANDBOX_${kind}_ACTION_UNSUPPORTED`, operation: op, message: 'Worktree mounts require a Linux sandbox. Use --seed checkout or orbit sandbox cp.' };
  }
  return null;
}

/** The most a copy moves, either way (§8). */
export const SANDBOX_COPY_MAX_BYTES = 4 * 1024 ** 3;

export const KIND_STDIN = 0;
export const KIND_STDOUT = 1;
export const KIND_STDERR = 2;
export const KIND_CONTROL = 3;
/** One fragment of a worktree mount's message, either way; the relay carries it and never reads it. */
export const KIND_MOUNT = 4;

/** The supervisor's frame header: kind, then a big-endian length. */
const FRAME_HEADER = 5;
/** The largest frame either side sends (src/sandbox-init/protocol.go, maxFrame). */
export const MAX_FRAME = 1 << 20;

export type ExecRequest =
  | { op: 'run'; argv: string[] | null; tty: boolean; rows?: number; cols?: number; cwd?: string; term?: string }
  | { op: 'adb'; id: string; resume: boolean; offset: number }
  | { op: 'emu-reset'; id: string }
  | { op: 'emu-screenshot' }
  | { op: 'attach'; commandId: string; offset: number }
  | { op: 'kill'; commandId: string }
  | { op: 'tar-in' | 'tar-out'; path: string }
  | { op: 'mount'; mountId: string; readOnly: boolean }
  | { op: 'mount-attach'; mountId: string }
  /** `mountId` null: the sandbox's live mount, whichever it is. */
  | { op: 'unmount'; mountId: string | null }
  | { op: 'mount-direct'; mountId: string };

export class ExecQueryRefused extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/** The refusal of a protocol version this apiserver does not speak, naming the release that does (§8). */
export function versionRefusal(asked: string | null): ExecQueryRefused {
  const which = asked === null || asked === '' ? 'no protocol version' : `protocol v=${asked}`;
  return new ExecQueryRefused(
    SANDBOX_EXEC_VERSION_REFUSED,
    `This runner asked for sandbox exec with ${which}; this Orbit server speaks v=${SANDBOX_EXEC_PROTOCOL}. ` +
      `Update this runner to ${SANDBOX_EXEC_RELEASE} to use sandboxes.`,
  );
}

const COMMAND_ID = /^[A-Za-z0-9_-]{1,64}$/;
const TERM = /^[A-Za-z0-9._+-]{1,64}$/;
/** A mount's id: the 128 random bits the runner chose, as HELLO carries them (contracts/sandbox-mount/v1 §6.8). */
const MOUNT_ID = /^[0-9a-f]{32}$/;
const MAX_ARGV_BYTES = 64 << 10;

function bad(message: string): ExecQueryRefused {
  return new ExecQueryRefused(SANDBOX_EXEC_BAD_REQUEST, message);
}

function size(q: URLSearchParams, name: string): number | undefined {
  const raw = q.get(name);
  if (raw === null || raw === '') return undefined;
  if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535) throw bad(`${name} must be a whole number from 1 to 65535.`);
  return Number(raw);
}

/** A path before the row's kind is known: present. checkExecPaths checks the rest against the kind. */
function pathParam(raw: string | null, name: string): string {
  if (!raw) throw bad(`${name} must be an absolute path in the sandbox.`);
  return raw;
}

/**
 * The request's `cwd` or `path` against the row's kind (docs/windows-sandbox-design.md §7): a Windows row takes only
 * drive-absolute paths (windows-sandbox-path.ts, the rule admission runs too), and any other row only absolute POSIX
 * paths. Android takes neither op, and is refused by the kind/op matrix first.
 */
export function checkExecPaths(request: ExecRequest, kind: SandboxKind): void {
  const check = (value: string, name: string) => {
    if (kind === 'WINDOWS') {
      if (!isWindowsSandboxPath(value)) throw bad(WINDOWS_PATH_MESSAGE);
    } else if (!value.startsWith('/') || value.includes('\0') || Buffer.byteLength(value, 'utf8') > 4096) {
      throw bad(`${name} must be an absolute path in the sandbox.`);
    }
  };
  if (request.op === 'run' && request.cwd !== undefined) check(request.cwd, 'cwd');
  if (request.op === 'tar-in' || request.op === 'tar-out') check(request.path, 'path');
}

/** The request a query makes, or why it is refused. The version is checked first. */
export function parseExecQuery(q: URLSearchParams): ExecRequest {
  const v = q.get('v');
  if (v !== SANDBOX_EXEC_PROTOCOL) throw versionRefusal(v);
  const op = q.get('op') ?? 'run';
  switch (op) {
    case 'adb':
    case 'emu-reset':
    case 'emu-screenshot': {
      const allowed = new Set(['v', 'op', 'access_token']);
      if (op !== 'emu-screenshot') allowed.add('id');
      if (op === 'adb') { allowed.add('resume'); allowed.add('offset'); }
      for (const key of q.keys()) {
        if (!allowed.delete(key)) throw bad('Unexpected or repeated Android operation parameter.');
      }
      if (op === 'emu-screenshot') return { op };
      const id = q.get('id') ?? '';
      if (!MOUNT_ID.test(id)) throw bad('The operation ID must be 32 lowercase hexadecimal digits.');
      if (op === 'emu-reset') return { op, id };
      const resume = q.has('resume');
      const raw = q.get('offset') ?? '0';
      if (resume !== q.has('offset') || (resume && q.get('resume') !== '1') ||
          !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw bad('Invalid Android resume offset.');
      return { op, id, resume, offset: Number(raw) };
    }
    case 'run': {
      const argv = q.getAll('argv');
      if (argv.some((word) => word.includes('\0'))) throw bad('A command word cannot hold a NUL byte.');
      if (argv.reduce((n, word) => n + Buffer.byteLength(word), 0) > MAX_ARGV_BYTES) throw bad('The command is too long.');
      const rows = size(q, 'rows');
      const cols = size(q, 'cols');
      if ((rows === undefined) !== (cols === undefined)) throw bad('rows and cols go together.');
      const ttyRaw = q.get('tty');
      const tty = ttyRaw === null ? argv.length === 0 : ttyRaw === '1' || ttyRaw === 'true';
      const cwdRaw = q.get('cwd');
      const term = q.get('term') ?? undefined;
      if (term !== undefined && !TERM.test(term)) throw bad('term is not a terminal type.');
      return {
        op,
        argv: argv.length > 0 ? argv : null,
        tty,
        ...(rows !== undefined && cols !== undefined ? { rows, cols } : {}),
        ...(cwdRaw !== null ? { cwd: pathParam(cwdRaw, 'cwd') } : {}),
        ...(term !== undefined ? { term } : {}),
      };
    }
    case 'attach':
    case 'kill': {
      const commandId = q.get('id') ?? '';
      if (!COMMAND_ID.test(commandId)) throw bad(`${op} needs the command's id.`);
      if (op === 'kill') return { op, commandId };
      const raw = q.get('offset') ?? '0';
      if (!/^\d{1,15}$/.test(raw)) throw bad('offset must be a whole number of bytes.');
      return { op, commandId, offset: Number(raw) };
    }
    case 'tar-in':
    case 'tar-out':
      return { op, path: pathParam(q.get('path'), 'path') };
    case 'mount':
    case 'mount-attach':
    case 'mount-direct':
    case 'unmount': {
      const raw = q.get('id');
      if (op === 'unmount' && (raw === null || raw === '')) return { op, mountId: null };
      if (raw === null || !MOUNT_ID.test(raw)) throw bad(`${op} needs the mount's id: 32 lowercase hexadecimal digits.`);
      if (op !== 'mount') return { op, mountId: raw };
      const mode = q.get('mode') ?? 'read-write';
      if (mode !== 'read-write' && mode !== 'read-only') throw bad('mode is read-write or read-only.');
      return { op, mountId: raw, readOnly: mode === 'read-only' };
    }
    default:
      throw bad(`Unknown op ${JSON.stringify(op).slice(0, 40)}: run, attach, kill, tar-in, tar-out, mount, mount-attach, mount-direct or unmount.`);
  }
}

/** The shell `orbit sandbox exec <id>` gets with no command: a login shell, bash when the image has it, in /work. */
export const LOGIN_SHELL: readonly string[] = Object.freeze([
  '/bin/sh',
  '-c',
  'cd /work 2>/dev/null; if command -v bash >/dev/null 2>&1; then exec bash -l; fi; exec sh -l',
]);

/**
 * A Windows run's first stdin record (docs/windows-sandbox-design.md §7): the command, its cwd, env and terminal,
 * which never appear in the Kubernetes argv, so the CONNECT allowlist stays closed. No argv: an interactive pwsh in
 * C:\work on a ConPTY, which the guest agent starts.
 */
export function windowsRunRecord(request: Extract<ExecRequest, { op: 'run' }>, env: string[]): Buffer {
  return encodeFrame(KIND_CONTROL, Buffer.from(JSON.stringify({
    ...(request.argv ? { argv: request.argv } : {}),
    ...(request.cwd !== undefined ? { cwd: request.cwd } : {}),
    ...(env.length > 0 ? { env } : {}),
    tty: request.tty,
    ...(request.tty && request.rows !== undefined && request.cols !== undefined ? { rows: request.rows, cols: request.cols } : {}),
  }), 'utf8'));
}

/**
 * A macOS run's first stdin record: a Windows one's (docs/macos-sandbox-plan.md §3), with the terminal's name, which
 * the guest agent leaves to the caller. No argv: an interactive zsh in the work directory.
 */
export function macosRunRecord(request: Extract<ExecRequest, { op: 'run' }>, env: string[]): Buffer {
  const named = !request.tty || env.some((kv) => kv.startsWith('TERM='));
  return windowsRunRecord(request, named ? env : [...env, `TERM=${request.term ?? 'xterm-256color'}`]);
}

/** The largest Windows or macOS run record the guest's side reads (src/vm-init/internal/wire, MaxRunRequest). */
export const WINDOWS_RUN_RECORD_MAX = 64 << 10;

/** What a Windows run Pod's `orbit-win-init ctl` is asked (§4's allowlist); the command itself goes in windowsRunRecord. */
function windowsCtlCommand(request: ExecRequest): string[] {
  switch (request.op) {
    case 'run':
      return [WINDOWS_INIT, 'ctl', 'run', '--frames'];
    case 'attach':
      return [WINDOWS_INIT, 'ctl', 'attach', '--frames', request.commandId, String(request.offset)];
    case 'kill':
      return [WINDOWS_INIT, 'ctl', 'kill', request.commandId];
    case 'tar-in':
    case 'tar-out':
      return [WINDOWS_INIT, 'ctl', request.op, request.path];
    case 'emu-screenshot':
      return [WINDOWS_INIT, 'ctl', 'screenshot'];
    case 'emu-reset':
      throw new Error('A machine reset runs through the sandbox lifecycle.');
    default:
      throw new Error(`A Windows or macOS sandbox has no ${request.op}.`);
  }
}

/**
 * What the relay runs in the run Pod for a request: always the supervisor's `ctl`, never the command itself (§2).
 * `env` is the image's environment (the row's `imageEnv`), and `workingDir` its working directory. A Windows row's
 * supervisor is `orbit-win-init` (windowsCtlCommand); a macOS machine's channel takes the same verbs with no program.
 */
export function ctlCommand(request: ExecRequest, image: { env: string[]; workingDir: string | null }, kind: SandboxKind = 'LINUX'): string[] {
  if (kind === 'WINDOWS') return windowsCtlCommand(request);
  if (kind === 'MACOS') return windowsCtlCommand(request).slice(2);
  switch (request.op) {
    case 'adb':
      return ['/.orbit/orbit-emu-init', 'ctl', 'adb', request.resume ? 'resume' : 'open', request.id, String(request.offset)];
    case 'emu-screenshot':
      return ['/.orbit/orbit-emu-init', 'ctl', 'screenshot'];
    case 'emu-reset':
      throw new Error('Android reset runs through the sandbox lifecycle.');
    case 'run': {
      const env = [...image.env];
      if (request.tty && !env.some((kv) => kv.startsWith('TERM='))) env.push(`TERM=${request.term ?? 'xterm-256color'}`);
      const cwd = request.argv ? (request.cwd ?? (image.workingDir || '/')) : (request.cwd ?? '/');
      return [
        SANDBOX_INIT, 'ctl', 'run', '--frames', '--cwd', cwd,
        ...env.flatMap((kv) => ['--env', kv]),
        ...(request.tty ? ['--tty'] : []),
        ...(request.tty && request.rows !== undefined && request.cols !== undefined ? ['--rows', String(request.rows), '--cols', String(request.cols)] : []),
        '--', ...(request.argv ?? LOGIN_SHELL),
      ];
    }
    case 'attach':
      return [SANDBOX_INIT, 'ctl', 'attach', '--frames', request.commandId, String(request.offset)];
    case 'kill':
      return [SANDBOX_INIT, 'ctl', 'kill', request.commandId];
    case 'tar-in':
    case 'tar-out':
      return [SANDBOX_INIT, 'ctl', request.op, request.path];
    case 'mount':
      return [SANDBOX_INIT, 'ctl', 'mount', request.mountId, ...(request.readOnly ? ['--read-only'] : [])];
    case 'mount-attach':
      return [SANDBOX_INIT, 'ctl', 'mount-attach', request.mountId];
    case 'mount-direct':
      return [SANDBOX_INIT, 'ctl', 'mount-direct', request.mountId];
    case 'unmount':
      // The relay names the mount before it runs anything (sandbox-exec.ts): an unmount with no id never gets here.
      return [SANDBOX_INIT, 'ctl', 'unmount', request.mountId ?? ''];
  }
}

/** One supervisor frame: kind, length, bytes. */
export function encodeFrame(kind: number, payload: Buffer): Buffer {
  const out = Buffer.allocUnsafe(FRAME_HEADER + payload.length);
  out[0] = kind;
  out.writeUInt32BE(payload.length, 1);
  payload.copy(out, FRAME_HEADER);
  return out;
}

/** Cuts the supervisor's frames out of the stream `ctl --frames` writes, whatever chunks it arrives in. */
export class FrameReader {
  private pending: Buffer = Buffer.alloc(0);

  /** The whole frames `chunk` completes; throws on a frame over MAX_FRAME, which no supervisor writes. */
  push(chunk: Buffer): Array<{ kind: number; payload: Buffer }> {
    this.pending = this.pending.length === 0 ? chunk : Buffer.concat([this.pending, chunk]);
    const frames: Array<{ kind: number; payload: Buffer }> = [];
    let at = 0;
    while (this.pending.length - at >= FRAME_HEADER) {
      const length = this.pending.readUInt32BE(at + 1);
      if (length > MAX_FRAME) throw new Error(`the supervisor sent a frame of ${length} bytes`);
      if (this.pending.length - at < FRAME_HEADER + length) break;
      frames.push({ kind: this.pending[at], payload: Buffer.from(this.pending.subarray(at + FRAME_HEADER, at + FRAME_HEADER + length)) });
      at += FRAME_HEADER + length;
    }
    this.pending = at === 0 ? this.pending : Buffer.from(this.pending.subarray(at));
    return frames;
  }

  /** Bytes of a frame not yet complete. */
  get buffered(): number {
    return this.pending.length;
  }
}

/** A WebSocket message of the exec protocol: its kind byte, then the payload. */
export function message(kind: number, payload: Buffer | string): Buffer {
  const body = typeof payload === 'string' ? Buffer.from(payload, 'utf8') : payload;
  return Buffer.concat([Buffer.from([kind]), body]);
}

export function controlMessage(value: Record<string, unknown>): Buffer {
  return message(KIND_CONTROL, JSON.stringify(value));
}

/**
 * Why a sandbox stopped under a command, for the end its client is told: ` (LOST: <failure>)`, ` (IDLE)` with no
 * failure recorded, or nothing when the stop reason is not known.
 */
export function stoppedWhy(stopReason: string | null, failure: string | null): string {
  if (!stopReason) return '';
  const said = failure?.trim().replace(/[.]$/, '');
  return ` (${stopReason}${said ? `: ${said}` : ''})`;
}

/** What a client is told of a command's end, from the supervisor's `exit` (src/sandbox-init/ctl.go, exitCode). */
export function endMessage(end: { code?: number; signal?: number; killed?: string }): Record<string, unknown> {
  switch (end.killed) {
    case 'KILLED_UNATTACHED':
      return { type: 'killed', reason: end.killed, code: 255, message: 'the command was killed after 10 minutes without a client' };
    case 'SANDBOX_STOPPED':
      if (end.code === undefined) return { type: 'killed', reason: end.killed, code: 255, message: 'the sandbox stopped while the command ran' };
      break;
    case 'KILLED':
      return { type: 'killed', reason: end.killed, code: end.code ?? (end.signal ? 128 + end.signal : 255), message: 'the command was killed' };
  }
  if (end.code !== undefined) return { type: 'exit', code: end.code };
  if (end.signal) return { type: 'exit', code: 128 + end.signal, signal: end.signal };
  return { type: 'killed', reason: 'SANDBOX_STOPPED', code: 255, message: 'the sandbox stopped while the command ran' };
}
