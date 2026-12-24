import { readFileSync, statSync } from 'node:fs';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';

import type { KubeExec, KubeExecOptions } from './kube-client';
import { openExecStream } from './kube-http-client';
import type { MacosHost } from './macos-sandbox-profile';

/**
 * The apiserver's side of one Mac's host channel (deploy/managed-runner/mac-channel; docs/macos-sandbox-plan.md §3): JSON
 * over HTTP with a bearer token, and an exec framed as Kubernetes frames `pods/exec`. A request names a machine by its
 * sandbox's row and a profile, nothing else: the image, the size and every other parameter are the Mac's configuration.
 *
 * A request that could not be sent or answered is MacChannelUnreachable: it may have been carried out, so a caller reads
 * the machine back by name. An answer at or above 400 is a MacChannelError with the channel's own code. A create and a
 * delete go on when their caller leaves, and the same one again waits for the first.
 */

/** `GET /v1/info`, as far as the apiserver reads it. */
export interface MacChannelInfo {
  schemaVersion: number;
  instanceId: string;
  host: { freeBytes: number };
  minFreeBytes: number;
  /** The machines this Mac runs at once: the capacity the apiserver plans with (§5). */
  maxMachines: number;
  /** Null when the Mac would not say, which is as good as locked: nothing is restored then. */
  consoleLocked: boolean | null;
  images: Array<{ profile: string; digest: string; baked: boolean }>;
}

/** A machine as the channel tells it. */
export interface MacMachine {
  /** `ms-<row id>`. */
  name: string;
  /** The row's id. */
  uid: string;
  profile: string;
  /** The image's digest. */
  image: string;
  startedAt: string;
  phase: 'starting' | 'ready' | 'resetting' | 'stopping' | 'stopped' | 'failed';
  ready: boolean;
  /** The last reset asked for. */
  resetId?: string;
  failure?: { reason: string; message: string };
}

export class MacChannelError extends Error {
  constructor(
    readonly status: number,
    /** The channel's own: `MACHINE_LIMIT`, `CONSOLE_LOCKED`, a watchdog's reason, … */
    readonly code: string,
    /** Its English sentence. */
    readonly said: string,
  ) {
    super(`${code}: ${said}`);
    this.name = 'MacChannelError';
  }
}

export class MacChannelUnreachable extends Error {
  constructor(
    message: string,
    /** False: no connection was made, so nothing was asked of the Mac. */
    readonly connected = true,
  ) {
    super(message);
    this.name = 'MacChannelUnreachable';
  }
}

/** The name of a sandbox's machine on its Mac, which is all the channel knows it by. */
export function macMachineName(sandboxId: string): string {
  return 'ms-' + sandboxId;
}

/** The sandbox a machine's name carries, or null for no such name. */
export function sandboxOfMacMachine(name: string): string | null {
  return /^ms-([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/.exec(name)?.[1] ?? null;
}

/** A read is answered from the channel's memory. A Mac that takes longer than this is not answering. */
const READ_TIMEOUT_MS = 5_000;
const CONNECT_TIMEOUT_MS = 3_000;

export class MacChannelClient {
  constructor(private readonly host: MacosHost) {}

  /** Read again for every request, so a rotated token is followed. Nobody but its owner may read the file. */
  private token(): string {
    const file = this.host.tokenSecret;
    let token = '';
    try {
      const info = statSync(file);
      if (info.isFile() && (info.mode & 0o077) === 0) token = readFileSync(file, 'utf8').trim();
    } catch { /* said below */ }
    if (token.length < 32) throw new MacChannelUnreachable(`the token of the Mac ${this.host.name} is not a file only its owner can read, with at least 32 characters`, false);
    return token;
  }

  private async call<T>(method: 'GET' | 'PUT' | 'DELETE', path: string, options: { body?: unknown; missing?: boolean; timeoutMs?: number } = {}): Promise<T | null> {
    const what = `the Mac ${this.host.name}`;
    const token = this.token();
    const payload = options.body === undefined ? undefined : JSON.stringify(options.body);
    const url = new URL(path, this.host.url);
    const timeoutMs = options.timeoutMs ?? READ_TIMEOUT_MS;
    const { status, text } = await new Promise<{ status: number; text: string }>((resolve, reject) => {
      let connected = false;
      const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        method, agent: false,
        headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) }) },
      }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('error', (error) => fail(error));
        res.on('end', () => {
          clearTimeout(limit);
          resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') });
        });
      });
      const fail = (error: Error) => {
        clearTimeout(limit);
        clearTimeout(connecting);
        reject(new MacChannelUnreachable(`${what} did not answer: ${error.message}`, connected));
      };
      const limit = setTimeout(() => req.destroy(new Error(`no answer within ${timeoutMs / 1000} s`)), timeoutMs);
      const connecting = setTimeout(() => req.destroy(new Error(`no connection within ${CONNECT_TIMEOUT_MS / 1000} s`)), CONNECT_TIMEOUT_MS);
      limit.unref();
      connecting.unref();
      req.on('socket', (socket) => socket.once('connect', () => {
        connected = true;
        clearTimeout(connecting);
      }));
      req.on('error', fail);
      req.end(payload);
    });
    if (status === 404 && options.missing) return null;
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      throw new MacChannelUnreachable(`${what} answered ${status} with a body that is not JSON`);
    }
    if (status >= 400 || status < 200) {
      const refusal = (body ?? {}) as { code?: unknown; message?: unknown };
      throw new MacChannelError(status, typeof refusal.code === 'string' ? refusal.code : `HTTP_${status}`,
        typeof refusal.message === 'string' ? refusal.message.slice(0, 2000) : `${what} answered ${status}.`);
    }
    return body as T | null;
  }

  async info(): Promise<MacChannelInfo> {
    const info = await this.call<MacChannelInfo>('GET', '/v1/info');
    if (info?.schemaVersion !== 1 || !Array.isArray(info.images) || !Number.isSafeInteger(info.maxMachines)) {
      throw new MacChannelUnreachable(`the Mac ${this.host.name} answered with no channel information this server can read`);
    }
    return info;
  }

  async machines(): Promise<MacMachine[]> {
    return (await this.call<{ machines: MacMachine[] | null }>('GET', '/v1/machines'))?.machines ?? [];
  }

  machine(name: string): Promise<MacMachine | null> {
    return this.call<MacMachine>('GET', `/v1/machines/${encodeURIComponent(name)}`, { missing: true });
  }

  /** The sandbox's machine, once it is ready and proven: about ten seconds, `timeoutMs` at most. */
  async create(sandboxId: string, profile: string, timeoutMs: number): Promise<MacMachine> {
    return (await this.call<MacMachine>('PUT', `/v1/machines/${macMachineName(sandboxId)}`, { body: { uid: sandboxId, profile }, timeoutMs }))!;
  }

  /** Returns once the machine is gone; one that was not there is gone. */
  async delete(sandboxId: string, timeoutMs: number): Promise<void> {
    await this.call('DELETE', `/v1/machines/${macMachineName(sandboxId)}?uid=${sandboxId}`, { missing: true, timeoutMs });
  }

  /**
   * One of the guest agent's verbs in a machine (`command`, without a program's name), as `KubeExec`: the exec relay and
   * the lifecycle use it as they use `pods/exec`. A machine has no containers, so `container` is not sent.
   */
  async exec(name: string, options: KubeExecOptions): Promise<KubeExec> {
    const url = new URL(`/v1/machines/${encodeURIComponent(name)}/exec`, this.host.url);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    for (const part of options.command) url.searchParams.append('command', part);
    if (options.stdin) url.searchParams.set('stdin', 'true');
    url.searchParams.set('stdout', 'true');
    url.searchParams.set('stderr', 'true');
    return openExecStream({ url, what: `EXEC ${name} on the Mac ${this.host.name}`, token: this.token(), handshakeTimeoutMs: READ_TIMEOUT_MS }, options);
  }
}
