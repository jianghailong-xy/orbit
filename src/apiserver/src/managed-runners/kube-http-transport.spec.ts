import assert from 'node:assert/strict';
import { Agent, createServer as createHttpsServer } from 'node:https';
import { createServer as createTcpServer, type AddressInfo, type Server as TcpServer, type Socket } from 'node:net';
import { test } from 'node:test';
import { createServer as createTlsServer, type TLSSocket } from 'node:tls';

import { KubeAmbiguousError, KubeUnreachableError } from './kube-client';
import { httpsTransport, kubeHttpsTransport, type KubeTls, type KubeTransportRequest } from './kube-http-client';

// The real HTTPS transport against servers on 127.0.0.1, for the one thing the scripted transport of
// kube-http-client.spec.ts cannot show: whether a failed request ever reached the API server. Before
// the TLS session is up nothing was sent — KubeUnreachableError, which spends no provisioning attempt;
// after it, a request may have been applied — KubeAmbiguousError, read back before it is retried.
// The TLS servers use a pre-shared key, so no certificate is needed; nothing leaves the loopback
// interface and no cluster is involved.

const KEY = Buffer.from('6f72626974206b756265207472616e73706f727420746573742070736b210a0a', 'hex');
const PSK = {
  pskCallback: () => ({ psk: KEY, identity: 'orbit-transport-test' }),
  ciphers: 'PSK-AES128-GCM-SHA256',
  minVersion: 'TLSv1.2',
  maxVersion: 'TLSv1.2',
  checkServerIdentity: () => undefined,
} as unknown as KubeTls;

function request(port: number, timeoutMs = 2_000): KubeTransportRequest {
  return { method: 'GET', url: new URL(`https://127.0.0.1:${port}/api/v1/namespaces/orbit-cloud-test/pods/mr-x`), headers: {}, timeoutMs, tls: PSK };
}

async function listening<T extends TcpServer>(server: T): Promise<{ port: number; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  server.on('secureConnection', (socket: TLSSocket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function pskServer(onRequest: (socket: TLSSocket) => void) {
  return createTlsServer(
    { pskCallback: (_socket, identity) => (identity === 'orbit-transport-test' ? KEY : null), ciphers: 'PSK-AES128-GCM-SHA256', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' },
    (socket) => socket.once('data', () => onRequest(socket)),
  );
}

test('nothing listening: the API server was never reached', async () => {
  const gone = await listening(createTcpServer());
  const { port } = gone;
  await gone.close();
  const error = await httpsTransport.request(request(port)).catch((e: unknown) => e);
  assert.ok(error instanceof KubeUnreachableError, String(error));
  assert.match((error as Error).message, /ECONNREFUSED/);
});

test('a connection reset before the TLS session is up, as a VM\'s port forward does while its guest boots: never reached', async () => {
  const server = await listening(createTcpServer((socket) => socket.destroy()));
  try {
    const error = await httpsTransport.request(request(server.port)).catch((e: unknown) => e);
    assert.ok(error instanceof KubeUnreachableError, String(error));
  } finally {
    await server.close();
  }
});

test('a connection that never gets its TLS session within the deadline: never reached', async () => {
  const server = await listening(createTcpServer(() => undefined));
  try {
    const error = await httpsTransport.request(request(server.port, 300)).catch((e: unknown) => e);
    assert.ok(error instanceof KubeUnreachableError, String(error));
    assert.match((error as Error).message, /timed out/);
  } finally {
    await server.close();
  }
});

test('once the TLS session is up, a request that gets no answer may have been applied: ambiguous, not unreachable', async () => {
  const silent = await listening(pskServer(() => undefined));
  const hangsUp = await listening(pskServer((socket) => socket.destroy()));
  try {
    const timedOut = await httpsTransport.request(request(silent.port, 300)).catch((e: unknown) => e);
    assert.ok(timedOut instanceof KubeAmbiguousError && !(timedOut instanceof KubeUnreachableError), String(timedOut));
    assert.match((timedOut as Error).message, /timed out/);
    const cut = await httpsTransport.request(request(hangsUp.port)).catch((e: unknown) => e);
    assert.ok(cut instanceof KubeAmbiguousError && !(cut instanceof KubeUnreachableError), String(cut));
  } finally {
    await silent.close();
    await hangsUp.close();
  }
});

test('an answer comes back as it was sent', async () => {
  const server = await listening(pskServer((socket) => socket.end('HTTP/1.1 404 Not Found\r\ncontent-type: application/json\r\ncontent-length: 17\r\nconnection: close\r\n\r\n{"kind":"Status"}')));
  try {
    assert.deepEqual(await httpsTransport.request(request(server.port)), { status: 404, body: '{"kind":"Status"}' });
  } finally {
    await server.close();
  }
});

/**
 * A TLS server that answers each request on a connection in turn with `answer(n)` — the nth request on that
 * connection, from 1 — and counts the connections made to it. `answer` returning null hangs the connection up
 * without answering, as a server that closed it while it sat idle does to the next request.
 */
async function keepAliveServer(answer: (n: number) => string | null) {
  let connections = 0;
  const server = createTlsServer(
    { pskCallback: (_socket, identity) => (identity === 'orbit-transport-test' ? KEY : null), ciphers: 'PSK-AES128-GCM-SHA256', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' },
    (socket) => {
      connections += 1;
      let n = 0;
      socket.on('data', () => {
        n += 1;
        const text = answer(n);
        if (text === null) socket.destroy();
        else socket.write(text);
      });
    },
  );
  const handle = await listening(server);
  return { ...handle, connections: () => connections };
}

const KEPT_ANSWER = 'HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: keep-alive\r\n\r\n{}';

/**
 * The transport over a keep-alive agent of the spec's own. A PSK server has no certificate, so its requests bring their
 * own `checkServerIdentity`, and node:https keeps no connection such a request opened; the agent carries the same check
 * instead, as production's agent needs none (its requests carry a CA, a certificate and a key).
 */
function keptTransport() {
  const agent = new Agent({ keepAlive: true, checkServerIdentity: (PSK as { checkServerIdentity: () => undefined }).checkServerIdentity });
  return { transport: kubeHttpsTransport(agent), agent };
}

test('requests to one API server go over one kept connection, not a TLS handshake each', async () => {
  const server = await keepAliveServer(() => KEPT_ANSWER);
  const { transport, agent } = keptTransport();
  try {
    for (let i = 0; i < 4; i += 1) assert.deepEqual(await transport.request(request(server.port)), { status: 200, body: '{}' });
    assert.equal(server.connections(), 1, 'four requests, one connection');
  } finally {
    agent.destroy();
    await server.close();
  }
});

test('a kept connection the server hung up: a GET is sent again on a new one; a write is ambiguous, never unreachable', async () => {
  // Each connection answers its first request and hangs up on the second, as one closed while it sat idle.
  const server = await keepAliveServer((n) => (n === 1 ? KEPT_ANSWER : null));
  const { transport, agent } = keptTransport();
  try {
    assert.equal((await transport.request(request(server.port))).status, 200);
    // The new connection the GET was sent again on is kept in turn, and answers the write's first request.
    assert.equal((await transport.request(request(server.port))).status, 200, 'the GET was answered on a new connection');
    assert.equal(server.connections(), 2);
    const write: KubeTransportRequest = { ...request(server.port), method: 'POST', body: '{}' };
    const error = await transport.request(write).catch((e: unknown) => e);
    assert.ok(error instanceof KubeAmbiguousError && !(error instanceof KubeUnreachableError), String(error));
    assert.equal(server.connections(), 2, 'the write was not sent again');
  } finally {
    agent.destroy();
    await server.close();
  }
});

test("a DELETE's body goes with its length: the server reads its DeleteOptions, and the next request on the kept connection is answered", async () => {
  // node:http's parser on the server side, as strict as the API server's: a body with neither a length nor chunks is
  // no body to it, and whatever is left on the connection is the start of the next request. 016e8060c0's transport sent
  // a DELETE's that way, so production's API server applied no DeleteOptions and refused the next request on that kept
  // connection with HTTP 400 "400 Bad Request".
  const received: string[] = [];
  let connections = 0;
  const server = createHttpsServer(
    { pskCallback: (_socket, identity) => (identity === 'orbit-transport-test' ? KEY : null), ciphers: 'PSK-AES128-GCM-SHA256', minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' },
    (req, res) => {
      const parts: Buffer[] = [];
      req.on('data', (chunk: Buffer) => parts.push(chunk));
      req.on('end', () => {
        received.push(`${req.method} ${Buffer.concat(parts).toString('utf8')}`);
        res.writeHead(200, { 'content-type': 'application/json' }).end('{}');
      });
    },
  );
  server.on('secureConnection', () => (connections += 1));
  const handle = await listening(server);
  const { transport, agent } = keptTransport();
  try {
    const options = JSON.stringify({ apiVersion: 'v1', kind: 'DeleteOptions', preconditions: { uid: 'pod-uid-1' }, gracePeriodSeconds: 0 });
    assert.deepEqual(await transport.request({ ...request(handle.port), method: 'DELETE', body: options }), { status: 200, body: '{}' });
    assert.deepEqual(await transport.request(request(handle.port)), { status: 200, body: '{}' }, 'the GET after the DELETE is answered');
    assert.deepEqual(received, [`DELETE ${options}`, 'GET '], 'the DELETE carried its options, and the GET nothing');
    assert.equal(connections, 1, 'both went over one kept connection');
  } finally {
    agent.destroy();
    await handle.close();
  }
});
