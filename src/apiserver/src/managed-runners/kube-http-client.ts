import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import { isAbsolute } from 'node:path';

import {
  KubeAmbiguousError,
  KubeApiError,
  KubeUnreachableError,
  type ConfigMap,
  type JsonPatchOperation,
  type KubeExec,
  type KubeEvent,
  type KubeExecOptions,
  type KubeObject,
  type KubePods,
  type KubeResource,
  type KubeWatch,
  type KubeWatchEvent,
  type ManagedKubeClient,
  type NetworkPolicy,
  type PersistentVolume,
  type PersistentVolumeClaim,
  type Pod,
  type SandboxKubeClient,
  type SandboxNode,
  type Secret,
  type VolumeAttachment,
} from './kube-client';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { BLK_NAMESPACE } from './managed-runner-resources';

// `ws` carries no types of its own here; this is the part of its client the exec transport uses.
interface WsClient {
  readonly readyState: number;
  send(data: Buffer, options: { binary: boolean }, done?: (error?: Error) => void): void;
  close(code?: number): void;
  terminate(): void;
  pause(): void;
  resume(): void;
  on(event: 'open', listener: () => void): void;
  on(event: 'message', listener: (data: Buffer) => void): void;
  on(event: 'close', listener: (code: number, reason: Buffer) => void): void;
  on(event: 'error', listener: (error: Error) => void): void;
  on(event: 'unexpected-response', listener: (request: unknown, response: IncomingMessage) => void): void;
}
const WebSocket = require('ws') as {
  new (url: URL, protocols: string[], options: Record<string, unknown>): WsClient;
};

/**
 * The real Kubernetes client: plain HTTPS to one API server, for one namespace.
 *
 * Constructed only by `kubeClientFromProfile`, which the managed runner module calls only when the
 * feature is enabled and a valid profile names the kubeconfig file, the context, the API server and
 * the namespace. It never reads KUBECONFIG, ~/.kube, a kubeconfig's `current-context`, the context's
 * own namespace as a fallback, or the in-cluster service account files and environment; it refuses
 * exec and auth-provider plugins (they would run commands), basic auth and disabled TLS checks.
 *
 * Every request goes through a `KubeTransport`, so the unit tests stub the HTTP layer and no test
 * ever reaches a cluster. A timeout or a broken connection is a `KubeAmbiguousError`: a write that
 * ends that way may have been applied, and the manager reads it back before it tries again. One that
 * ends before the TLS session with the API server was up is a `KubeUnreachableError`: no request
 * reached it.
 *
 * Orbit Cloud sandboxes have a client of their own (`sandboxKubeClientFromProfile`), for the profile's
 * sandbox context and namespace: the same HTTPS for PVCs and Pods, and a WebSocket for `pods/exec`.
 * `KubeHttpClient`, the runners' client, has no exec.
 */

export interface KubeTransportRequest {
  method: 'GET' | 'POST' | 'DELETE' | 'PATCH';
  url: URL;
  headers: Record<string, string>;
  body?: string;
  /** 0: no deadline (a watch). */
  timeoutMs: number;
  tls: KubeTls;
}

export interface KubeTls {
  ca?: Buffer;
  cert?: Buffer;
  key?: Buffer;
}

export interface KubeTransportResponse {
  status: number;
  body: string;
}

export interface KubeTransport {
  request(request: KubeTransportRequest): Promise<KubeTransportResponse>;
  /** A long GET whose 2xx body is handed over chunk by chunk; any other answer's body is collected. */
  stream(
    request: KubeTransportRequest,
    onChunk: (chunk: string) => void,
  ): { abort(): void; done: Promise<KubeTransportResponse> };
}

export interface KubeHttpClientOptions {
  /** `https://host[:port]`, compared with the profile before this is constructed. */
  server: string;
  namespace: string;
  /** The files namespace, where only the mount credential's Secrets are written (`driveSecrets`). */
  filesNamespace?: string;
  tls: KubeTls;
  /** A bearer token, read again for every request so a rotated token file is followed. */
  token?: () => string;
  requestTimeoutMs: number;
  transport?: KubeTransport;
}

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;

function objectName(name: string): string {
  if (name.length > 253 || !DNS_SUBDOMAIN.test(name)) throw new Error(`not a Kubernetes object name: ${JSON.stringify(name)}`);
  return name;
}

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== '') search.set(key, value);
  const text = search.toString();
  return text ? `?${text}` : '';
}

/** The most of an answer's body an error carries. */
const ANSWER_EXCERPT_MAX = 300;

/**
 * How many times a DELETE with a UID precondition is sent again after a 409 while the object still has that UID. kine,
 * k3s's datastore for a single server, can answer such a DELETE that raced an update of the object with "Precondition
 * failed: UID in precondition: <uid>, UID in object meta: " (no UID at all), the object deleted all the same: 5 of 200
 * races on k3s v1.37.2, none of 200 on its embedded etcd. Sent again, the same precondition can still delete only that
 * one object; a successor under the name keeps its 409.
 */
const UID_CONFLICT_RECHECKS = 2;

/**
 * The API's answer, refused: its Status object's reason and message when it sent one. Any other body — such as the
 * HTTP server's own plain-text "400 Bad Request" to a request it could not parse — goes into the message as it came,
 * on one line and cut short.
 */
function apiError(response: KubeTransportResponse, what: string): KubeApiError {
  let reason = '';
  let statusMessage = '';
  try {
    const status = JSON.parse(response.body) as { reason?: string; message?: string };
    reason = status.reason ?? '';
    statusMessage = status.message ?? '';
  } catch {
    // Not a Status object.
  }
  if (statusMessage) return new KubeApiError(response.status, reason, `${what}: ${statusMessage}`);
  const body = response.body.replace(/\s+/g, ' ').trim();
  const excerpt = body.length > ANSWER_EXCERPT_MAX ? `${body.slice(0, ANSWER_EXCERPT_MAX)}…` : body;
  return new KubeApiError(response.status, reason, `${what}: HTTP ${response.status}${excerpt ? `: ${excerpt}` : ''}`);
}

export class KubeHttpClient implements ManagedKubeClient {
  readonly namespace: string;
  readonly persistentVolumeClaims: KubeResource<PersistentVolumeClaim>;
  readonly secrets: KubeResource<Secret>;
  readonly driveSecrets?: Pick<KubeResource<Secret>, 'get' | 'create' | 'delete'>;
  readonly pods: KubePods;
  readonly configMaps: Pick<KubeResource<ConfigMap>, 'get'>;
  readonly daemonRecords: Pick<KubeResource<ConfigMap>, 'get'>;
  private readonly server: URL;
  private readonly transport: KubeTransport;

  constructor(private readonly options: KubeHttpClientOptions) {
    this.server = new URL(options.server);
    if (this.server.protocol !== 'https:') throw new Error('the Kubernetes API server must be reached over https');
    if (this.server.pathname !== '/' || this.server.search || this.server.username) throw new Error('the Kubernetes API server URL must be a bare origin');
    if (!DNS_LABEL.test(options.namespace)) throw new Error(`not a namespace: ${JSON.stringify(options.namespace)}`);
    this.namespace = options.namespace;
    this.transport = options.transport ?? httpsTransport;
    this.persistentVolumeClaims = this.resource<PersistentVolumeClaim>('persistentvolumeclaims');
    this.secrets = this.resource<Secret>('secrets');
    if (options.filesNamespace !== undefined) {
      if (!DNS_LABEL.test(options.filesNamespace) || options.filesNamespace === options.namespace) {
        throw new Error(`not a files namespace: ${JSON.stringify(options.filesNamespace)}`);
      }
      const { get, create, delete: remove } = this.resource<Secret>('secrets', options.filesNamespace);
      this.driveSecrets = { get, create, delete: remove };
    }
    this.pods = { ...this.resource<Pod>('pods'), patch: (name, operations) => this.patchPod(name, operations) };
    // Read only: the manager can be shown a fencing receipt, and cannot write one.
    const configMaps = this.resource<ConfigMap>('configmaps');
    this.configMaps = { get: configMaps.get };
    // Read only as well: the node plugin alone writes its daemon records.
    this.daemonRecords = { get: this.resource<ConfigMap>('configmaps', BLK_NAMESPACE).get };
  }

  async getNode(name: string): Promise<SandboxNode | null> {
    const response = await this.send('GET', `/api/v1/nodes/${objectName(name)}`);
    return response.status === 404 ? null : this.parse<SandboxNode>(response, `GET node ${name}`);
  }

  async getPersistentVolume(name: string): Promise<PersistentVolume | null> {
    const response = await this.send('GET', `/api/v1/persistentvolumes/${objectName(name)}`);
    if (response.status === 404) return null;
    return this.parse<PersistentVolume>(response, `GET persistentvolume ${name}`);
  }

  /** A JSON Patch of one PV: all its operations, or none when a `test` fails. */
  async patchPersistentVolume(name: string, operations: JsonPatchOperation[]): Promise<PersistentVolume> {
    const response = await this.send('PATCH', `/api/v1/persistentvolumes/${objectName(name)}`, JSON.stringify(operations), 'application/json-patch+json');
    return this.parse<PersistentVolume>(response, `PATCH persistentvolume ${name}`);
  }

  /** A JSON Patch of one PVC of the namespace: all its operations, or none when a `test` fails. */
  async patchPersistentVolumeClaim(name: string, operations: JsonPatchOperation[]): Promise<PersistentVolumeClaim> {
    const response = await this.send('PATCH', `/api/v1/namespaces/${this.namespace}/persistentvolumeclaims/${objectName(name)}`, JSON.stringify(operations), 'application/json-patch+json');
    return this.parse<PersistentVolumeClaim>(response, `PATCH persistentvolumeclaims ${name}`);
  }

  /** A claim's requested storage raised to `storage`, only if it is still the claim of `uid`. */
  growPersistentVolumeClaim(name: string, uid: string, storage: string): Promise<PersistentVolumeClaim> {
    return this.patchPersistentVolumeClaim(name, [
      { op: 'test', path: '/metadata/uid', value: uid },
      { op: 'replace', path: '/spec/resources/requests/storage', value: storage },
    ]);
  }

  /** Whether a cluster-scoped object exists at `path` (a 404 is no; any other refusal is thrown). */
  async clusterObjectExists(path: string, what: string): Promise<boolean> {
    const response = await this.send('GET', path);
    if (response.status === 404) return false;
    this.parse<unknown>(response, what);
    return true;
  }

  async listVolumeAttachments(): Promise<VolumeAttachment[]> {
    const response = await this.send('GET', '/apis/storage.k8s.io/v1/volumeattachments');
    return this.parse<{ items?: VolumeAttachment[] }>(response, 'LIST volumeattachments').items ?? [];
  }

  /** The namespace's events that `fieldSelector` selects (core `v1`). */
  async listEvents(fieldSelector: string): Promise<KubeEvent[]> {
    const response = await this.send('GET', `/api/v1/namespaces/${this.namespace}/events${query({ fieldSelector })}`);
    return this.parse<{ items?: KubeEvent[] }>(response, 'LIST events').items ?? [];
  }

  /** A JSON Patch of one Pod of the namespace: all its operations, or none when a `test` fails. */
  private async patchPod(name: string, operations: JsonPatchOperation[]): Promise<Pod> {
    const response = await this.send('PATCH', `/api/v1/namespaces/${this.namespace}/pods/${objectName(name)}`, JSON.stringify(operations), 'application/json-patch+json');
    return this.parse<Pod>(response, `PATCH pods ${name}`);
  }

  /** `group`: the API group's path, `/api/v1` for the core group. */
  resource<T extends KubeObject>(plural: string, namespace = this.namespace, group = '/api/v1'): KubeResource<T> {
    const base = `${group}/namespaces/${namespace}/${plural}`;
    return {
      get: async (name) => {
        const response = await this.send('GET', `${base}/${objectName(name)}`);
        if (response.status === 404) return null;
        return this.parse<T>(response, `GET ${plural} ${name}`);
      },
      create: async (object, options) => {
        if (object.metadata.namespace && object.metadata.namespace !== namespace) {
          throw new Error(`refusing to create ${plural} ${object.metadata.name} outside namespace ${namespace}`);
        }
        objectName(object.metadata.name);
        const response = await this.send('POST', `${base}${query({ dryRun: options?.dryRun ? 'All' : undefined })}`, JSON.stringify(object));
        return this.parse<T>(response, `POST ${plural} ${object.metadata.name}`);
      },
      delete: async (name, options) => {
        const path = `${base}/${objectName(name)}`;
        // The API server takes a DELETE's options from its body alone when it has one, the query's dryRun included:
        // the dry run is said in both.
        const body = JSON.stringify({
          apiVersion: 'v1',
          kind: 'DeleteOptions',
          ...(options?.uid ? { preconditions: { uid: options.uid } } : {}),
          ...(options?.gracePeriodSeconds !== undefined ? { gracePeriodSeconds: options.gracePeriodSeconds } : {}),
          ...(options?.dryRun ? { dryRun: ['All'] } : {}),
        });
        for (let rechecks = 0; ; rechecks += 1) {
          const response = await this.send('DELETE', `${path}${query({ dryRun: options?.dryRun ? 'All' : undefined })}`, body);
          if (response.status === 404 || (response.status >= 200 && response.status < 300)) return;
          const refused = apiError(response, `DELETE ${plural} ${name}`);
          if (response.status !== 409 || !options?.uid || rechecks === UID_CONFLICT_RECHECKS) throw refused;
          // The UID precondition did not hold, the answer says; the object itself tells whether it is gone or a successor.
          const current = await this.send('GET', path);
          if (current.status === 404) return;
          if (this.parse<T>(current, `GET ${plural} ${name}`).metadata.uid !== options.uid) throw refused;
        }
      },
      list: async (options) => {
        const response = await this.send('GET', `${base}${query({ labelSelector: options?.labelSelector })}`);
        return this.parse<{ items?: T[] }>(response, `LIST ${plural}`).items ?? [];
      },
      watch: (options, onEvent) =>
        this.watch<T>(
          `${base}${query({
            watch: 'true',
            allowWatchBookmarks: 'true',
            labelSelector: options.labelSelector,
            resourceVersion: options.resourceVersion,
          })}`,
          onEvent,
        ),
    };
  }

  private request(
    method: KubeTransportRequest['method'],
    path: string,
    body: string | undefined,
    timeoutMs: number,
    contentType = 'application/json',
  ): KubeTransportRequest {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body !== undefined) headers['content-type'] = contentType;
    const token = this.options.token?.();
    if (token) headers.authorization = `Bearer ${token}`;
    return { method, url: new URL(path, this.server), headers, body, timeoutMs, tls: this.options.tls };
  }

  private send(method: KubeTransportRequest['method'], path: string, body?: string, contentType?: string): Promise<KubeTransportResponse> {
    return this.transport.request(this.request(method, path, body, this.options.requestTimeoutMs, contentType));
  }

  private parse<T>(response: KubeTransportResponse, what: string): T {
    if (response.status < 200 || response.status >= 300) throw apiError(response, what);
    try {
      return JSON.parse(response.body) as T;
    } catch {
      throw new KubeAmbiguousError(`${what}: the answer was not JSON`);
    }
  }

  private watch<T>(path: string, onEvent: (event: KubeWatchEvent<T>) => void): KubeWatch {
    let pending = '';
    const stream = this.transport.stream(this.request('GET', path, undefined, 0), (chunk) => {
      pending += chunk;
      for (let newline = pending.indexOf('\n'); newline >= 0; newline = pending.indexOf('\n')) {
        const line = pending.slice(0, newline).trim();
        pending = pending.slice(newline + 1);
        if (line) onEvent(JSON.parse(line) as KubeWatchEvent<T>);
      }
    });
    return {
      stop: () => stream.abort(),
      done: stream.done.then((response) => {
        if (response.status < 200 || response.status >= 300) throw apiError(response, `WATCH ${path}`);
      }),
    };
  }
}

/**
 * One request over `agent` (false: a connection of its own). A body goes with its length, whatever the method:
 * node:https frames a POST's or a PATCH's body by itself (chunked) but sends a DELETE's with neither a length nor chunks,
 * so the API server reads that DELETE as one without a body. Its DeleteOptions — the UID precondition, the grace — were
 * then never applied, and on a kept connection the body stayed there as the start of the next request, which the server
 * refused whole: HTTP 400, "400 Bad Request" (production, 2026-12-14).
 */
function sendOnce(request: KubeTransportRequest, agent: https.Agent | false): Promise<KubeTransportResponse> {
  return new Promise((resolve, reject) => {
    let reached = false;
    const lost = (what: string) => (reached ? new KubeAmbiguousError(what) : new KubeUnreachableError(what));
    const headers = request.body === undefined ? request.headers : { ...request.headers, 'content-length': String(Buffer.byteLength(request.body)) };
    const req = https.request(
      request.url,
      { method: request.method, headers, ...request.tls, agent },
      (res) => {
        const parts: Buffer[] = [];
        res.on('data', (chunk: Buffer) => parts.push(chunk));
        res.on('end', () => {
          clearTimeout(timer);
          resolve({ status: res.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') });
        });
        res.on('error', (error) => req.destroy(error));
      },
    );
    // A kept connection's TLS session is already up: the request is sent on it at once.
    req.on('socket', (socket) => {
      if (req.reusedSocket) reached = true;
      else socket.once('secureConnect', () => (reached = true));
    });
    const timer = setTimeout(() => req.destroy(lost(`${request.method} ${request.url.pathname} timed out`)), request.timeoutMs);
    req.on('error', (error) => {
      clearTimeout(timer);
      if (agent && req.reusedSocket && request.method === 'GET' && !(error instanceof KubeAmbiguousError)) {
        reject(new KeptConnectionLost(error.message));
        return;
      }
      reject(error instanceof KubeAmbiguousError ? error : lost(`${request.method} ${request.url.pathname} failed: ${error.message}`));
    });
    if (request.body !== undefined) req.write(request.body);
    req.end();
  });
}

/**
 * How long a connection to the API server is kept open with no request on it: short, so a kept connection is seldom one
 * the server closed while it sat idle (one that is, is handled by `httpsTransport`), and long enough to span a pass.
 */
export const KUBE_KEPT_CONNECTION_IDLE_MS = 30_000;

/**
 * The connections requests go over, kept open between requests to the same API server with the same TLS material (the
 * agent keys its pool by them), as client-go keeps its own: a request on a kept connection costs one round trip, not
 * a TCP connect and a TLS handshake first. From the production apiserver host to orbit-ws03's API server, on
 * 2026-12-14, a GET took 24 ms (median; 85 ms p99) on a new connection and 8 ms (23 ms) on a kept one. Requests carry
 * their CA, certificate and key (`KubeTls`) and nothing else: node:https keeps no connection a request brought its own
 * `checkServerIdentity` to.
 */
const keptConnections = new https.Agent({ keepAlive: true, timeout: KUBE_KEPT_CONNECTION_IDLE_MS });

/** A GET whose kept connection failed: sent again, on a new connection. */
class KeptConnectionLost extends Error {}

/**
 * node:https, with the deadline as a timer of its own: the socket timeout alone is an idle timeout.
 * A request goes out only once the TLS session is up, so whatever ends it before then — refused,
 * reset, timed out, a name that does not resolve — never reached the API server. A request on a kept connection
 * (one an earlier request opened) may have reached it, whatever ends it. A GET that fails there is sent once more on
 * a new connection — the server may have closed the kept one while it sat idle; any other request is ambiguous, and
 * the manager reads it back before it tries again. A watch has a connection of its own.
 */
export const httpsTransport: KubeTransport = kubeHttpsTransport(keptConnections);

/** `httpsTransport` over the connections of `agent`: the specs' own keep-alive agent, for servers of their own. */
export function kubeHttpsTransport(agent: https.Agent): KubeTransport {
  return {
    request: (request) =>
      sendOnce(request, agent).catch((error: unknown) => {
        if (!(error instanceof KeptConnectionLost)) throw error;
        // Once more through the agent, which opens a new connection and keeps it; should that find another kept one
        // lost too, on a connection of its own.
        return sendOnce(request, agent).catch((again: unknown) => {
          if (again instanceof KeptConnectionLost) return sendOnce(request, false);
          throw again;
        });
      }),
    stream: watchStream,
  };
}

/** A watch: a long GET on a connection of its own, its 2xx body handed over chunk by chunk. */
function watchStream(request: KubeTransportRequest, onChunk: (chunk: string) => void): ReturnType<KubeTransport['stream']> {
  let req: ReturnType<typeof https.request> | undefined;
  const done = new Promise<KubeTransportResponse>((resolve, reject) => {
    req = https.request(request.url, { method: request.method, headers: request.headers, ...request.tls, agent: false }, (res) => {
      const status = res.statusCode ?? 0;
      const parts: Buffer[] = [];
      res.setEncoding('utf8');
      res.on('data', (chunk: string) => (status >= 200 && status < 300 ? onChunk(chunk) : parts.push(Buffer.from(chunk))));
      res.on('end', () => resolve({ status, body: Buffer.concat(parts).toString('utf8') }));
      res.on('close', () => resolve({ status, body: '' }));
    });
    req.on('error', (error) => {
      // Stopping a watch is how it normally ends; anything else broke it.
      if (aborted) resolve({ status: 200, body: '' });
      else reject(new KubeAmbiguousError(`watch failed: ${error.message}`));
    });
    req.end();
  });
  let aborted = false;
  return {
    abort: () => {
      aborted = true;
      req?.destroy();
    },
    done,
  };
}

/** The entry of a kubeconfig list called `name`, exactly; never a default, never the current one. */
function named(list: unknown, key: 'cluster' | 'user' | 'context', name: string): Record<string, unknown> {
  const found = (Array.isArray(list) ? (list as Array<Record<string, unknown>>) : []).filter((entry) => entry?.name === name);
  if (found.length !== 1) throw new Error(`the kubeconfig has ${found.length === 0 ? 'no' : 'more than one'} ${key} named ${JSON.stringify(name)}`);
  const body = found[0][key];
  if (!body || typeof body !== 'object') throw new Error(`the kubeconfig ${key} ${JSON.stringify(name)} is empty`);
  return body as Record<string, unknown>;
}

export interface KubeClientDependencies {
  readFile?: (path: string) => Buffer;
  transport?: KubeTransport;
}

/** What a profile says about one context: the kubeconfig file and what its context must agree with. */
interface KubeContextRef {
  kubeconfig: string;
  context: string;
  apiServer: string;
  namespace: string;
}

/**
 * Reads the one kubeconfig file a profile names (JSON — `kubectl config view --raw --flatten -o json`
 * writes it), takes the one context it names, and checks that context against the profile's API server
 * and namespace before anything is sent.
 */
function kubeconfigAccess(ref: KubeContextRef, readFile?: (path: string) => Buffer): { server: string; tls: KubeTls; token?: () => string } {
  const read = readFile ?? ((path: string) => readFileSync(path));
  const file = (path: unknown, what: string): Buffer => {
    if (typeof path !== 'string' || !isAbsolute(path)) throw new Error(`the kubeconfig's ${what} must be an absolute path`);
    return read(path);
  };
  let config: Record<string, unknown>;
  try {
    config = JSON.parse(read(ref.kubeconfig).toString('utf8')) as Record<string, unknown>;
  } catch (error) {
    throw new Error(`the kubeconfig ${ref.kubeconfig} is not readable JSON: ${(error as Error).message}`);
  }
  const context = named(config.contexts, 'context', ref.context);
  const cluster = named(config.clusters, 'cluster', String(context.cluster ?? ''));
  const user = named(config.users, 'user', String(context.user ?? ''));

  const server = String(cluster.server ?? '').replace(/\/+$/, '');
  if (server !== ref.apiServer) {
    throw new Error(`context ${ref.context} points at ${server || 'no server'}, not the profile's ${ref.apiServer}`);
  }
  if (context.namespace !== undefined && context.namespace !== ref.namespace) {
    throw new Error(`context ${ref.context} names namespace ${String(context.namespace)}, not the profile's ${ref.namespace}`);
  }
  if (cluster['insecure-skip-tls-verify'] === true) throw new Error('a context that skips TLS verification is refused');
  for (const unsupported of ['exec', 'auth-provider', 'username', 'password']) {
    if (user[unsupported] !== undefined) throw new Error(`the kubeconfig user uses ${unsupported}, which the managed runner manager does not support`);
  }

  const tls: KubeTls = {};
  if (typeof cluster['certificate-authority-data'] === 'string') tls.ca = Buffer.from(cluster['certificate-authority-data'], 'base64');
  else if (cluster['certificate-authority'] !== undefined) tls.ca = file(cluster['certificate-authority'], 'certificate-authority');

  if (typeof user['client-certificate-data'] === 'string') tls.cert = Buffer.from(user['client-certificate-data'], 'base64');
  else if (user['client-certificate'] !== undefined) tls.cert = file(user['client-certificate'], 'client-certificate');
  if (typeof user['client-key-data'] === 'string') tls.key = Buffer.from(user['client-key-data'], 'base64');
  else if (user['client-key'] !== undefined) tls.key = file(user['client-key'], 'client-key');
  if (!!tls.cert !== !!tls.key) throw new Error('a client certificate needs its key, and a key its certificate');

  let token: (() => string) | undefined;
  if (typeof user.token === 'string' && user.token) {
    const fixed = user.token;
    token = () => fixed;
  } else if (user.tokenFile !== undefined) {
    const tokenFile = user.tokenFile;
    file(tokenFile, 'tokenFile');
    token = () => file(tokenFile, 'tokenFile').toString('utf8').trim();
  }
  if (!token && !tls.cert) throw new Error(`the kubeconfig user of context ${ref.context} has no token or client certificate`);

  return { server, tls, token };
}

/** The real client for an enabled, valid profile: the runners' context and namespace. */
export function kubeClientFromProfile(profile: ManagedRunnerProfile, deps: KubeClientDependencies = {}): KubeHttpClient {
  return new KubeHttpClient({
    ...kubeconfigAccess(profile.kubernetes, deps.readFile),
    namespace: profile.kubernetes.namespace,
    ...(profile.files ? { filesNamespace: profile.files.namespace } : {}),
    requestTimeoutMs: profile.lifecycle.requestTimeoutSeconds * 1000,
    transport: deps.transport,
  });
}

/** The sandboxes' client for a profile with a `sandbox` section: its own context and namespace, never the runners'. */
export function sandboxKubeClientFromProfile(profile: ManagedRunnerProfile, deps: KubeClientDependencies = {}): SandboxKubeClient {
  const context = profile.sandbox?.context;
  if (!context) throw new Error('the managed runner profile has no sandbox section');
  if (context.namespace === profile.kubernetes.namespace) throw new Error("sandboxes never share the runners' namespace");
  return sandboxKubeClient({
    ...kubeconfigAccess(context, deps.readFile),
    namespace: context.namespace,
    requestTimeoutMs: profile.lifecycle.requestTimeoutSeconds * 1000,
    transport: deps.transport,
  });
}

/** The dedicated service manager uses the same transport with its own namespace and credential. */
export function serviceKubeClientFromProfile(profile: ManagedRunnerProfile, deps: KubeClientDependencies = {}): SandboxKubeClient {
  const context = profile.services?.context;
  if (!context) throw new Error('the managed runner profile has no services section');
  return sandboxKubeClient({
    ...kubeconfigAccess(context, deps.readFile),
    namespace: context.namespace,
    requestTimeoutMs: profile.lifecycle.requestTimeoutSeconds * 1000,
    transport: deps.transport,
  });
}

/** The sandbox namespace's client: PVCs and Pods over the transport, `pods/exec` over a WebSocket. */
export function sandboxKubeClient(options: Omit<KubeHttpClientOptions, 'filesNamespace'>): SandboxKubeClient {
  const base = new KubeHttpClient(options);
  const claims = base.persistentVolumeClaims;
  const pods = base.pods;
  const policies = base.resource<NetworkPolicy>('networkpolicies', base.namespace, '/apis/networking.k8s.io/v1');
  return {
    namespace: base.namespace,
    persistentVolumeClaims: { create: claims.create, get: claims.get, list: claims.list, delete: claims.delete },
    growPersistentVolumeClaim: (name, uid, storage) => base.growPersistentVolumeClaim(name, uid, storage),
    networkPolicies: { create: policies.create, get: policies.get, list: policies.list, delete: policies.delete },
    pods: { create: pods.create, get: pods.get, list: pods.list, watch: pods.watch, delete: pods.delete },
    exec: (pod, execOptions) => openExec(options, pod, execOptions),
    listVolumeAttachments: () => base.listVolumeAttachments(),
    getNode: (name) => base.getNode(name),
    runtimeClassExists: (name) => base.clusterObjectExists(`/apis/node.k8s.io/v1/runtimeclasses/${objectName(name)}`, `GET runtimeclass ${name}`),
    storageClassExists: (name) => base.clusterObjectExists(`/apis/storage.k8s.io/v1/storageclasses/${objectName(name)}`, `GET storageclass ${name}`),
    listEvents: (fieldSelector) => base.listEvents(fieldSelector),
  };
}

// The Kubernetes streaming protocol: each binary message is a channel byte and its data. v5 adds the
// close-a-stream message, which is the only way to give a command EOF on its stdin.
const EXEC_PROTOCOL = 'v5.channel.k8s.io';
const STDIN = 0;
const STDOUT = 1;
const STDERR = 2;
const STATUS = 3;
const RESIZE = 4;
const CLOSE_STREAM = 255;
const OPEN = 1;

/** The Status object the API sends on the status channel once the command has ended. */
interface ExecStatus {
  status?: string;
  reason?: string;
  message?: string;
  code?: number;
  details?: { causes?: Array<{ reason?: string; message?: string }> };
}

function exitCodeOf(status: ExecStatus, what: string): { exitCode: number } {
  if (status.status === 'Success') return { exitCode: 0 };
  const code = status.reason === 'NonZeroExitCode' ? status.details?.causes?.find((c) => c.reason === 'ExitCode')?.message : undefined;
  if (code !== undefined && /^\d+$/.test(code)) return { exitCode: Number(code) };
  throw new KubeApiError(status.code ?? 500, status.reason ?? '', `${what}: ${status.message ?? 'the command could not be run'}`);
}

/**
 * `pods/exec` over a WebSocket: a GET upgrade, which the API authorizes by `get` and `create` on
 * `pods/exec`. The request deadline covers the upgrade only; an open exec has none.
 */
async function openExec(client: Omit<KubeHttpClientOptions, 'filesNamespace'>, pod: string, options: KubeExecOptions): Promise<KubeExec> {
  if (options.command.length === 0) throw new Error('an exec needs a command');
  const what = `EXEC pods ${objectName(pod)}`;
  const url = new URL(`/api/v1/namespaces/${client.namespace}/pods/${pod}/exec`, client.server);
  url.protocol = 'wss:';
  for (const part of options.command) url.searchParams.append('command', part);
  if (options.container !== undefined) url.searchParams.set('container', options.container);
  if (options.stdin) url.searchParams.set('stdin', 'true');
  url.searchParams.set('stdout', 'true');
  if (options.tty) url.searchParams.set('tty', 'true');
  else url.searchParams.set('stderr', 'true');
  return openExecStream({ url, what, tls: client.tls, token: client.token?.(), handshakeTimeoutMs: client.requestTimeoutMs }, options);
}

/**
 * An exec over a WebSocket that speaks Kubernetes' v5 framing: `pods/exec`, and a Mac host channel's
 * (mac-channel-client.ts), which frames its own as Kubernetes does. `url` names the command and the streams already.
 */
export function openExecStream(
  target: { url: URL; what: string; tls?: KubeTls; token?: string; handshakeTimeoutMs: number },
  options: KubeExecOptions,
): Promise<KubeExec> {
  const { what } = target;
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(target.url, [EXEC_PROTOCOL], {
      ...target.tls,
      headers: target.token ? { authorization: `Bearer ${target.token}` } : {},
      handshakeTimeout: target.handshakeTimeoutMs,
      perMessageDeflate: false,
    });
    let opened = false;
    let status: ExecStatus | undefined;
    let failure = '';
    let settle!: (outcome: () => { exitCode: number }) => void;
    const done = new Promise<{ exitCode: number }>((resolveDone, rejectDone) => {
      settle = (outcome) => {
        try {
          resolveDone(outcome());
        } catch (error) {
          rejectDone(error);
        }
      };
    });
    // A caller that only streams must not turn a lost connection into an unhandled rejection.
    done.catch(() => undefined);

    const send = (channel: number, data: Buffer): Promise<void> =>
      new Promise((sent, failed) => {
        if (socket.readyState !== OPEN) return failed(new KubeAmbiguousError(`${what}: the stream is closed`));
        socket.send(Buffer.concat([Buffer.from([channel]), data]), { binary: true }, (error) =>
          error ? failed(new KubeAmbiguousError(`${what}: ${error.message}`)) : sent(),
        );
      });
    const control = (channel: number, data: Buffer) => void send(channel, data).catch(() => undefined);
    const needStdin = () => {
      if (!options.stdin) throw new Error(`${what}: opened without stdin`);
    };

    socket.on('open', () => {
      opened = true;
      resolve({
        write: async (data) => {
          needStdin();
          await send(STDIN, data);
        },
        closeStdin: () => {
          needStdin();
          control(CLOSE_STREAM, Buffer.from([STDIN]));
        },
        resize: (columns, rows) => control(RESIZE, Buffer.from(JSON.stringify({ Width: columns, Height: rows }))),
        pause: () => socket.pause(),
        resume: () => socket.resume(),
        close: () => {
          socket.resume();
          socket.close(1000);
        },
        done,
      });
    });
    socket.on('message', (data) => {
      if (data.length === 0) return;
      const payload = data.subarray(1);
      if (data[0] === STDOUT) options.onStdout?.(payload);
      else if (data[0] === STDERR) options.onStderr?.(payload);
      else if (data[0] === STATUS) {
        try {
          status = JSON.parse(payload.toString('utf8')) as ExecStatus;
        } catch {
          failure = 'the status was not JSON';
        }
      }
    });
    socket.on('unexpected-response', (_request, response) => {
      const parts: Buffer[] = [];
      response.on('data', (chunk: Buffer) => parts.push(chunk));
      response.on('end', () => {
        reject(apiError({ status: response.statusCode ?? 0, body: Buffer.concat(parts).toString('utf8') }, what));
        socket.terminate();
      });
    });
    socket.on('error', (error) => {
      failure = error.message;
      if (!opened) reject(new KubeAmbiguousError(`${what} failed: ${error.message}`));
    });
    socket.on('close', (code) => {
      settle(() => {
        if (status) return exitCodeOf(status, what);
        throw new KubeAmbiguousError(`${what}: the stream ended with no status (${failure || `close ${code}`})`);
      });
    });
  });
}
