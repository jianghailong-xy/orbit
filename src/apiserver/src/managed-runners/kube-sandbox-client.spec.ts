import assert from 'node:assert/strict';
import type { IncomingMessage } from 'node:http';
import https from 'node:https';
import type { AddressInfo, Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';

import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { KubeAmbiguousError, KubeApiError, sandboxPodState, type KubeExec, type NetworkPolicy, type Pod } from './kube-client';
import {
  KubeHttpClient,
  kubeClientFromProfile,
  sandboxKubeClient,
  sandboxKubeClientFromProfile,
  type KubeTls,
  type KubeTransport,
  type KubeTransportRequest,
} from './kube-http-client';

// The sandbox manager's client (docs/sandbox-design.md §4.1): which context and namespace it is bound
// to, its PVC and Pod requests at the HTTP layer, and `pods/exec` over a real WebSocket against a stub
// API server on 127.0.0.1 (TLS with a pre-shared key, so no certificate is needed). No cluster.

const PROFILE = testManagedRunnerProfile({ sandbox: true });
const SANDBOX = PROFILE.sandbox!.context;

function kubeconfig(server: string, context: string, namespace: string, token: string) {
  return JSON.stringify({
    apiVersion: 'v1',
    kind: 'Config',
    'current-context': 'production',
    clusters: [{ name: 'c', cluster: { server } }],
    users: [{ name: 'u', user: { token } }],
    contexts: [{ name: context, context: { cluster: 'c', user: 'u', namespace } }],
  });
}

const readProfileFiles = (path: string): Buffer => {
  if (path === SANDBOX.kubeconfig) return Buffer.from(kubeconfig(SANDBOX.apiServer, SANDBOX.context, SANDBOX.namespace, 'sandbox-token'));
  if (path === PROFILE.kubernetes.kubeconfig) {
    return Buffer.from(kubeconfig(PROFILE.kubernetes.apiServer, PROFILE.kubernetes.context, PROFILE.kubernetes.namespace, 'runner-token'));
  }
  throw new Error(`ENOENT: ${path}`);
};

function recording(body: unknown = {}) {
  const sent: KubeTransportRequest[] = [];
  const transport: KubeTransport = {
    async request(request) {
      sent.push(request);
      return { status: 200, body: JSON.stringify(body) };
    },
    stream(request) {
      sent.push(request);
      return { abort: () => undefined, done: Promise.resolve({ status: 200, body: '' }) };
    },
  };
  return { sent, transport };
}

test('the sandbox client acts in the sandbox context and namespace: PVCs, Pods and mount peer policies, with the sandbox credential, and reads attachments and its two classes', async () => {
  const { sent, transport } = recording({ items: [] });
  const kube = sandboxKubeClientFromProfile(PROFILE, { readFile: readProfileFiles, transport });
  assert.equal(kube.namespace, 'orbit-cloud-sandboxes');
  const pvc = { apiVersion: 'v1' as const, kind: 'PersistentVolumeClaim' as const, metadata: { name: 'sandbox-a' }, spec: {} };
  const pod: Pod = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'sandbox-a' }, spec: {} };
  const policy: NetworkPolicy = {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name: 'mount-peer-a' },
    spec: { podSelector: {}, policyTypes: ['Ingress'] },
  };
  await kube.persistentVolumeClaims.create(pvc);
  await kube.persistentVolumeClaims.get('sandbox-a');
  await kube.persistentVolumeClaims.list({ labelSelector: 'orbit.dev/deployment=x' });
  await kube.persistentVolumeClaims.delete('sandbox-a', { uid: 'u1' });
  await kube.pods.create(pod);
  await kube.pods.get('sandbox-a');
  await kube.pods.list();
  await kube.pods.watch({ resourceVersion: '7' }, () => undefined).done;
  await kube.pods.delete('sandbox-a', { gracePeriodSeconds: 0 });
  await kube.listVolumeAttachments();
  await kube.getNode('workstation');
  await kube.runtimeClassExists('gvisor');
  await kube.storageClassExists('sandbox-data-xfs');
  await kube.listEvents('involvedObject.uid=u1');
  await kube.networkPolicies.create(policy);
  await kube.networkPolicies.get('mount-peer-a');
  await kube.networkPolicies.list({ labelSelector: 'orbit.dev/deployment=x' });
  await kube.networkPolicies.delete('mount-peer-a', { uid: 'u2' });
  const claims = '/api/v1/namespaces/orbit-cloud-sandboxes/persistentvolumeclaims';
  const pods = '/api/v1/namespaces/orbit-cloud-sandboxes/pods';
  const policies = '/apis/networking.k8s.io/v1/namespaces/orbit-cloud-sandboxes/networkpolicies';
  assert.deepEqual(
    sent.map((r) => `${r.method} ${r.url.pathname}${r.url.search}`),
    [
      `POST ${claims}`,
      `GET ${claims}/sandbox-a`,
      `GET ${claims}?labelSelector=orbit.dev%2Fdeployment%3Dx`,
      `DELETE ${claims}/sandbox-a`,
      `POST ${pods}`,
      `GET ${pods}/sandbox-a`,
      `GET ${pods}`,
      `GET ${pods}?watch=true&allowWatchBookmarks=true&resourceVersion=7`,
      `DELETE ${pods}/sandbox-a`,
      'GET /apis/storage.k8s.io/v1/volumeattachments',
      'GET /api/v1/nodes/workstation',
      'GET /apis/node.k8s.io/v1/runtimeclasses/gvisor',
      'GET /apis/storage.k8s.io/v1/storageclasses/sandbox-data-xfs',
      // §16.12: the namespace's events of one Pod, by field selector, in the sandbox namespace only.
      'GET /api/v1/namespaces/orbit-cloud-sandboxes/events?fieldSelector=involvedObject.uid%3Du1',
      // A mount's peer policy (docs/sandbox-worktree-mount-plan.md §6.13.6), in the sandbox namespace only.
      `POST ${policies}`,
      `GET ${policies}/mount-peer-a`,
      `GET ${policies}?labelSelector=orbit.dev%2Fdeployment%3Dx`,
      `DELETE ${policies}/mount-peer-a`,
    ],
  );
  assert.ok(sent.every((r) => r.headers.authorization === 'Bearer sandbox-token' && r.url.origin === SANDBOX.apiServer));
  assert.deepEqual(Object.keys(kube).sort(), [
    'exec',
    'getNode',
    'growPersistentVolumeClaim',
    'listEvents',
    'listVolumeAttachments',
    'namespace',
    'networkPolicies',
    'persistentVolumeClaims',
    'pods',
    'runtimeClassExists',
    'storageClassExists',
  ]);
  await assert.rejects(
    kube.pods.create({ ...pod, metadata: { name: 'p', namespace: PROFILE.kubernetes.namespace } }),
    /outside namespace orbit-cloud-sandboxes/,
  );
  await assert.rejects(
    kube.networkPolicies.create({ ...policy, metadata: { name: 'mount-peer-b', namespace: PROFILE.kubernetes.namespace } }),
    /outside namespace orbit-cloud-sandboxes/,
  );
});

test('a RuntimeClass or StorageClass that is not there reads false; any other refusal is thrown', async () => {
  const answers = [404, 200, 403];
  const transport: KubeTransport = {
    async request() {
      const status = answers.shift()!;
      return { status, body: JSON.stringify(status === 403 ? { kind: 'Status', reason: 'Forbidden', message: 'forbidden' } : {}) };
    },
    stream() {
      return { abort: () => undefined, done: Promise.resolve({ status: 200, body: '' }) };
    },
  };
  const kube = sandboxKubeClientFromProfile(PROFILE, { readFile: readProfileFiles, transport });
  assert.equal(await kube.runtimeClassExists('gvisor'), false);
  assert.equal(await kube.storageClassExists('sandbox-data-xfs'), true);
  await assert.rejects(kube.runtimeClassExists('gvisor'), /forbidden/);
});

test('a profile without sandboxes, or whose sandbox context names another namespace or server, gets no client', () => {
  assert.throws(() => sandboxKubeClientFromProfile(testManagedRunnerProfile(), { readFile: readProfileFiles }), /no sandbox section/);
  const wrongNamespace = (path: string) =>
    Buffer.from(kubeconfig(SANDBOX.apiServer, SANDBOX.context, PROFILE.kubernetes.namespace, path));
  assert.throws(() => sandboxKubeClientFromProfile(PROFILE, { readFile: wrongNamespace }), /names namespace/);
  const wrongServer = () => Buffer.from(kubeconfig('https://elsewhere.invalid:6443', SANDBOX.context, SANDBOX.namespace, 't'));
  assert.throws(() => sandboxKubeClientFromProfile(PROFILE, { readFile: wrongServer }), /points at/);
});

test("the runners' client still has no exec, and no name reaches the exec subresource", async () => {
  const { sent, transport } = recording();
  const kube = kubeClientFromProfile(PROFILE, { readFile: readProfileFiles, transport });
  assert.equal((kube as unknown as { exec?: unknown }).exec, undefined);
  assert.equal((kube.pods as unknown as { exec?: unknown }).exec, undefined);
  assert.equal(Object.getOwnPropertyNames(KubeHttpClient.prototype).includes('exec'), false);
  await assert.rejects(kube.pods.get('mr-x/exec'), /not a Kubernetes object name/);
  await assert.rejects(kube.pods.delete('mr-x/exec'), /not a Kubernetes object name/);
  assert.equal(sent.length, 0);
});

// ---- the stub API server ------------------------------------------------------------------------

const KEY = Buffer.from('6f72626974206b75626520657865632074657374207073682121212121210a0a', 'hex');
const CLIENT_TLS = {
  pskCallback: () => ({ psk: KEY, identity: 'orbit-exec-test' }),
  ciphers: 'PSK-AES128-GCM-SHA256',
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  checkServerIdentity: () => undefined,
} as unknown as KubeTls;

interface ServerSocket {
  readonly protocol: string;
  send(data: Buffer): void;
  close(code?: number): void;
  terminate(): void;
  on(event: 'message', listener: (data: Buffer, isBinary: boolean) => void): void;
  on(event: 'close', listener: (code: number) => void): void;
}
const { WebSocketServer } = require('ws') as {
  WebSocketServer: new (options: { noServer: true }) => {
    handleUpgrade(request: IncomingMessage, socket: Duplex, head: Buffer, done: (socket: ServerSocket) => void): void;
  };
};

const channel = (id: number, data: string | Buffer) => Buffer.concat([Buffer.from([id]), Buffer.from(data)]);
const success = channel(3, JSON.stringify({ status: 'Success' }));
const exited = (code: number) =>
  channel(3, JSON.stringify({ status: 'Failure', reason: 'NonZeroExitCode', details: { causes: [{ reason: 'ExitCode', message: String(code) }] } }));

/** A stub API server: `onExec` plays the kubelet's side of each upgraded exec, `refuse` answers instead of upgrading. */
async function stubApiServer(
  run: (client: ReturnType<typeof sandboxKubeClient>) => Promise<void>,
  script: { onExec?: (socket: ServerSocket, url: URL, request: IncomingMessage) => void; refuse?: { status: number; body: unknown } },
) {
  const server = https.createServer({
    pskCallback: (_socket: unknown, identity: string) => (identity === 'orbit-exec-test' ? KEY : null),
    ciphers: 'PSK-AES128-GCM-SHA256',
    minVersion: 'TLSv1.2',
    maxVersion: 'TLSv1.2',
  } as https.ServerOptions);
  const sockets = new Set<Socket>();
  server.on('secureConnection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    if (script.refuse) {
      const body = JSON.stringify(script.refuse.body);
      socket.end(`HTTP/1.1 ${script.refuse.status} Refused\r\ncontent-type: application/json\r\ncontent-length: ${Buffer.byteLength(body)}\r\nconnection: close\r\n\r\n${body}`);
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => script.onExec!(ws, new URL(request.url!, 'https://stub'), request));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    await run(
      sandboxKubeClient({
        server: `https://127.0.0.1:${(server.address() as AddressInfo).port}`,
        namespace: 'orbit-cloud-sandboxes',
        tls: CLIENT_TLS,
        token: () => 'sandbox-token',
        requestTimeoutMs: 5_000,
      }),
    );
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** The output of an exec so far, and a wait for it to say something. */
function collected() {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  let wake: () => void = () => undefined;
  return {
    onStdout: (chunk: Buffer) => (out.push(chunk), wake()),
    onStderr: (chunk: Buffer) => (err.push(chunk), wake()),
    stdout: () => Buffer.concat(out).toString(),
    stderr: () => Buffer.concat(err).toString(),
    until: async (predicate: () => boolean) => {
      while (!predicate()) await new Promise<void>((resolve) => (wake = resolve));
    },
  };
}

test('exec streams stdin to the server and stdout and stderr back, resizes, closes stdin and reports the exit code', { timeout: 20_000 }, async () => {
  const seen: { url?: URL; authorization?: string; protocol?: string; method?: string; messages: Buffer[] } = { messages: [] };
  await stubApiServer(
    async (kube) => {
      const output = collected();
      const exec = await kube.exec('sandbox-a', {
        command: ['/.orbit/init', 'ctl', 'run', 'a b&c'],
        container: 'run',
        stdin: true,
        tty: false,
        onStdout: output.onStdout,
        onStderr: output.onStderr,
      });
      await output.until(() => output.stdout() === 'ready' && output.stderr() === 'warning');
      // Both ways while the stream is open: what is written comes back before stdin is closed.
      await exec.write(Buffer.from('one\n'));
      await output.until(() => output.stdout() === 'readyone\n');
      const large = Buffer.alloc(3 * 1024 * 1024, 'x');
      await exec.write(large);
      await output.until(() => output.stdout().length === 'readyone\n'.length + large.length);
      exec.resize(120, 40);
      exec.closeStdin();
      assert.deepEqual(await exec.done, { exitCode: 7 });
    },
    {
      onExec: (socket, url, request) => {
        seen.url = url;
        seen.authorization = request.headers.authorization;
        seen.protocol = socket.protocol;
        seen.method = request.method;
        socket.send(channel(1, 'ready'));
        socket.send(channel(2, 'warning'));
        socket.on('message', (data) => {
          seen.messages.push(data);
          if (data[0] === 0) socket.send(channel(1, data.subarray(1)));
          if (data[0] === 255) {
            socket.send(exited(7));
            socket.close(1000);
          }
        });
      },
    },
  );
  assert.equal(seen.method, 'GET');
  assert.equal(seen.protocol, 'v5.channel.k8s.io');
  assert.equal(seen.authorization, 'Bearer sandbox-token');
  assert.equal(seen.url!.pathname, '/api/v1/namespaces/orbit-cloud-sandboxes/pods/sandbox-a/exec');
  assert.deepEqual(seen.url!.searchParams.getAll('command'), ['/.orbit/init', 'ctl', 'run', 'a b&c']);
  assert.deepEqual(
    ['container', 'stdin', 'stdout', 'stderr', 'tty'].map((key) => seen.url!.searchParams.get(key)),
    ['run', 'true', 'true', 'true', null],
  );
  const control = seen.messages.filter((m) => m[0] !== 0);
  assert.deepEqual(control.map((m) => m[0]), [4, 255]);
  assert.deepEqual(JSON.parse(control[0].subarray(1).toString()), { Width: 120, Height: 40 });
  assert.deepEqual([...control[1]], [255, 0]);
});

test('a tty exec asks for no stderr, and one without stdin refuses writes', { timeout: 20_000 }, async () => {
  let query: URLSearchParams | undefined;
  await stubApiServer(
    async (kube) => {
      const exec = await kube.exec('sandbox-a', { command: ['sh'], tty: true });
      await assert.rejects(exec.write(Buffer.from('x')), /without stdin/);
      assert.throws(() => exec.closeStdin(), /without stdin/);
      assert.deepEqual(await exec.done, { exitCode: 0 });
    },
    {
      onExec: (socket, url) => {
        query = url.searchParams;
        socket.send(success);
        socket.close(1000);
      },
    },
  );
  assert.deepEqual(['stdin', 'stdout', 'stderr', 'tty'].map((key) => query!.get(key)), [null, 'true', null, 'true']);
});

test('closing an exec closes the connection, and an exec with no status is ambiguous', { timeout: 20_000 }, async () => {
  let closedBy: ((code: number) => void) | undefined;
  const serverClose = new Promise<number>((resolve) => (closedBy = resolve));
  await stubApiServer(
    async (kube) => {
      const exec = await kube.exec('sandbox-a', { command: ['sleep', '600'], stdin: true });
      exec.pause();
      exec.close();
      await assert.rejects(exec.done, KubeAmbiguousError);
      assert.equal(await serverClose, 1000);
      await assert.rejects(exec.write(Buffer.from('late')), KubeAmbiguousError);
    },
    { onExec: (socket) => socket.on('close', closedBy!) },
  );

  // The server drops the connection mid-command: the command's state is unknown.
  await stubApiServer(
    async (kube) => {
      const exec: KubeExec = await kube.exec('sandbox-a', { command: ['true'] });
      await assert.rejects(exec.done, KubeAmbiguousError);
    },
    { onExec: (socket) => setTimeout(() => socket.terminate(), 20) },
  );
});

test('what the API refuses is a KubeApiError: the upgrade, and a command that could not be run', { timeout: 20_000 }, async () => {
  await stubApiServer(
    async (kube) => {
      await assert.rejects(
        kube.exec('sandbox-a', { command: ['true'] }),
        (error: unknown) => error instanceof KubeApiError && error.status === 403 && /cannot get resource/.test(error.message),
      );
    },
    { refuse: { status: 403, body: { kind: 'Status', reason: 'Forbidden', message: 'cannot get resource "pods/exec"' } } },
  );
  await stubApiServer(
    async (kube) => {
      const exec = await kube.exec('sandbox-a', { command: ['/missing'] });
      await assert.rejects(exec.done, (error: unknown) => error instanceof KubeApiError && /no such file/.test(error.message));
    },
    {
      onExec: (socket) => {
        socket.send(channel(3, JSON.stringify({ status: 'Failure', reason: 'InternalError', message: 'exec: "/missing": no such file or directory', code: 500 })));
        socket.close(1000);
      },
    },
  );
});

test('an API server that cannot be reached rejects the exec', { timeout: 20_000 }, async () => {
  const kube = sandboxKubeClient({ server: 'https://127.0.0.1:1', namespace: 'orbit-cloud-sandboxes', tls: CLIENT_TLS, requestTimeoutMs: 2_000 });
  await assert.rejects(kube.exec('sandbox-a', { command: ['true'] }), KubeAmbiguousError);
  await assert.rejects(kube.exec('sandbox-a/../x', { command: ['true'] }), /not a Kubernetes object name/);
});

// ---- LOST detection and the fake ----------------------------------------------------------------

const pod = (status: Pod['status'], metadata: Partial<Pod['metadata']> = {}): Pod => ({
  apiVersion: 'v1',
  kind: 'Pod',
  metadata: { name: 'sandbox-a', uid: 'u1', ...metadata },
  spec: {},
  status,
});

test("what a run Pod's state says: gone, ended with why, terminating, running, pending, unknown", () => {
  assert.deepEqual(sandboxPodState(null), { state: 'GONE' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Running' }), 'another'), { state: 'GONE' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Running' }), 'u1'), { state: 'RUNNING' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Pending' })), { state: 'PENDING' });
  assert.deepEqual(sandboxPodState(pod(undefined)), { state: 'PENDING' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Unknown' })), { state: 'UNKNOWN' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Running' }, { deletionTimestamp: '2026-12-01T00:00:00Z' })), { state: 'TERMINATING' });
  assert.deepEqual(sandboxPodState(pod({ phase: 'Succeeded' })), { state: 'ENDED', phase: 'Succeeded' });
  assert.deepEqual(
    sandboxPodState(pod({ phase: 'Failed', reason: 'Evicted', message: 'low on memory' }, { deletionTimestamp: '2026-12-01T00:00:00Z' })),
    { state: 'ENDED', phase: 'Failed', reason: 'Evicted', message: 'low on memory' },
  );
  assert.deepEqual(
    sandboxPodState(pod({ phase: 'Failed', containerStatuses: [{ name: 'run', state: { terminated: { exitCode: 137, reason: 'OOMKilled' } } }] })),
    { state: 'ENDED', phase: 'Failed', reason: 'OOMKilled', exitCode: 137 },
  );
});

test('the fake sandbox client execs in a running Pod of its namespace, and the test plays the command', async () => {
  const cluster = new FakeKubeCluster('orbit-cloud-sandboxes');
  const kube = cluster.sandboxClient();
  await assert.rejects(kube.exec('sandbox-a', { command: ['true'] }), (e: unknown) => e instanceof KubeApiError && e.status === 404);
  await kube.pods.create({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'sandbox-a' }, spec: {} });
  cluster.onExec = (exec) => {
    exec.stdout('{"state":"ready"}');
    exec.exit(0);
  };
  const output = collected();
  const exec = await kube.exec('sandbox-a', { command: ['/.orbit/init', 'ctl', 'status'], stdin: true, onStdout: output.onStdout });
  await exec.write(Buffer.from('in'));
  exec.resize(80, 24);
  exec.closeStdin();
  assert.deepEqual(await exec.done, { exitCode: 0 });
  assert.equal(output.stdout(), '{"state":"ready"}');
  const [seen] = cluster.execs;
  assert.deepEqual(
    [seen.command, Buffer.concat(seen.stdin).toString(), seen.stdinClosed, seen.resizes],
    [['/.orbit/init', 'ctl', 'status'], 'in', true, [{ columns: 80, rows: 24 }]],
  );
});
