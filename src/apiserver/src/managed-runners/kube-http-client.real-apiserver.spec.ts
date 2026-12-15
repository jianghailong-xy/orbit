import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { KubeApiError, type KubeResource, type PersistentVolumeClaim, type Pod, type SandboxKubeClient, type Secret } from './kube-client';
import { kubeClientFromProfile, sandboxKubeClientFromProfile, type KubeHttpClient } from './kube-http-client';

// The real transport — the module's own kept connections, a kubeconfig's client certificate or token — against a REAL
// Kubernetes API server, so the bytes a request puts on the wire are judged by the server production runs (k3s), not
// by the fake cluster or a test server of our own. Production's HTTP 400s of 2026-12-14 came from there: a DELETE's
// body went out unframed, and the next request on its kept connection was refused whole.
//
// Opt in with ORBIT_KUBE_REAL_APISERVER, the path of a JSON file:
//   { "kubeconfig": "/abs/kubeconfig.json", "context": "default", "apiServer": "https://127.0.0.1:46443",
//     "runnerNamespace": "kube400-runners", "sandboxNamespace": "kube400-sandboxes",
//     "workers": 4, "rounds": 5, "idleGapsSeconds": [35] }
// scripts/kube-real-apiserver.sh starts a throwaway k3s in Docker, writes that file and runs this spec. Without the
// variable every test here is skipped. Objects are named kube400-…, made only in those two namespaces, and deleted.

interface RealApiServer {
  kubeconfig: string;
  context: string;
  apiServer: string;
  runnerNamespace: string;
  sandboxNamespace: string;
  /** Workers per namespace, all at once, and rounds per worker between two idle gaps. */
  workers?: number;
  rounds?: number;
  /** Pauses with no request at all between the mix's phases: longer than a kept connection's idle time. */
  idleGapsSeconds?: number[];
}

const configFile = process.env.ORBIT_KUBE_REAL_APISERVER;
const real = configFile ? (JSON.parse(readFileSync(configFile, 'utf8')) as RealApiServer) : undefined;
const skip = real ? false : 'set ORBIT_KUBE_REAL_APISERVER to run against a real API server (scripts/kube-real-apiserver.sh)';

const RUN = randomUUID().slice(0, 8);
const LABELS = { 'app.kubernetes.io/name': 'kube400-probe', 'kube400.orbit.dev/run': RUN };
const SELECTOR = `kube400.orbit.dev/run=${RUN}`;

/** The module's clients for the runners' and the sandboxes' namespace, from the kubeconfig as production builds them. */
function clients(api: RealApiServer): { runners: KubeHttpClient; sandboxes: SandboxKubeClient } {
  const base = testManagedRunnerProfile({ sandbox: true });
  const context = (namespace: string) => ({ kubeconfig: api.kubeconfig, context: api.context, apiServer: api.apiServer, namespace });
  const profile = {
    ...base,
    kubernetes: context(api.runnerNamespace),
    sandbox: { ...base.sandbox!, context: { ...base.sandbox!.context, ...context(api.sandboxNamespace) } },
  };
  return { runners: kubeClientFromProfile(profile), sandboxes: sandboxKubeClientFromProfile(profile) };
}

/** No such StorageClass: the claim stays Pending and nothing is provisioned. */
function claim(name: string): PersistentVolumeClaim {
  return {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: { name, labels: LABELS },
    spec: { storageClassName: 'kube400-none', accessModes: ['ReadWriteOnce'], resources: { requests: { storage: '1Gi' } } },
  };
}

/**
 * A Pod that never runs: `nodeName` binds it to a node that does not exist (no kubelet, no image pulled, and its delete
 * waits out its grace as a running Pod's does), or a node selector no node has keeps it unscheduled (deleted at once).
 * The padding makes its POST body about as large as a runner Pod's.
 */
function pod(name: string, placement: { nodeName: string } | { unscheduled: true }, claimName?: string): Pod {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, labels: LABELS, annotations: { 'kube400.orbit.dev/padding': 'x'.repeat(4096) } },
    spec: {
      ...('nodeName' in placement ? { nodeName: placement.nodeName } : { nodeSelector: { 'kube400.orbit.dev/no-such-node': 'true' } }),
      terminationGracePeriodSeconds: 30,
      containers: [{ name: 'runner', image: 'registry.invalid/kube400:1', command: ['sleep', 'infinity'] }],
      ...(claimName ? { volumes: [{ name: 'data', persistentVolumeClaim: { claimName } }] } : {}),
    },
  };
}

/** New TCP connections and HTTP requests made while `run` runs: how many requests a kept connection carried. */
async function counted<T>(run: () => Promise<T>): Promise<{ result: T; connections: number; requests: number }> {
  let connections = 0;
  let requests = 0;
  const onSocket = () => (connections += 1);
  const onRequest = () => (requests += 1);
  subscribe('net.client.socket', onSocket);
  subscribe('http.client.request.start', onRequest);
  try {
    return { result: await run(), connections, requests };
  } finally {
    unsubscribe('net.client.socket', onSocket);
    unsubscribe('http.client.request.start', onRequest);
  }
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Best effort, reported and never thrown: whatever this run left in a namespace, gone at once. */
async function sweep(kube: {
  pods: Pick<KubeResource<Pod>, 'list' | 'delete'>;
  persistentVolumeClaims: Pick<KubeResource<PersistentVolumeClaim>, 'list' | 'delete'>;
}): Promise<void> {
  const report = (error: unknown) => console.log(`sweep: ${String(error)}`);
  for (const leftover of await kube.pods.list({ labelSelector: SELECTOR }).catch((e: unknown) => (report(e), []))) {
    await kube.pods.delete(leftover.metadata.name, { gracePeriodSeconds: 0 }).catch(report);
  }
  for (const leftover of await kube.persistentVolumeClaims.list({ labelSelector: SELECTOR }).catch((e: unknown) => (report(e), []))) {
    await kube.persistentVolumeClaims.delete(leftover.metadata.name).catch(report);
  }
}

test("a DELETE's options reach the API server, and the next request on its kept connection is answered", { skip }, async () => {
  const { runners } = clients(real!);
  const name = `kube400-${RUN}-options`;
  try {
    const made = await runners.pods.create(pod(name, { nodeName: 'kube400-no-such-node' }));
    // The UID precondition is the single-writer gate's: a delete of a successor under the same name is refused.
    const refused = await runners.pods.delete(name, { uid: '00000000-0000-0000-0000-000000000000' }).then(() => null, (e: unknown) => e);
    assert.ok(refused instanceof KubeApiError && refused.status === 409, `the UID precondition was not applied: ${String(refused)}`);
    assert.match(refused.message, /the UID in the precondition \(0{8}-0{4}-0{4}-0{4}-0{12}\) does not match the UID in record/);
    // The same kept connection, at once: answered, and the Pod is untouched.
    const kept = await runners.pods.get(name);
    assert.equal(kept?.metadata.uid, made.metadata.uid);
    assert.equal(kept?.metadata.deletionTimestamp, undefined, 'a refused delete deleted nothing');
    // A dry run deletes nothing: the API server reads it from the body, not the query, once the body arrives.
    await runners.pods.delete(name, { uid: made.metadata.uid, dryRun: true });
    assert.equal((await runners.pods.get(name))?.metadata.deletionTimestamp, undefined, 'a dry-run delete deleted nothing');
    // The grace is the request's, not the Pod's own 30 s.
    await runners.pods.delete(name, { uid: made.metadata.uid, gracePeriodSeconds: 7 });
    const deleting = await runners.pods.get(name);
    assert.ok(deleting?.metadata.deletionTimestamp, 'the delete was accepted');
    assert.equal((deleting.metadata as { deletionGracePeriodSeconds?: number }).deletionGracePeriodSeconds, 7);
  } finally {
    // Reported, not thrown: a failed cleanup must not hide the assertion that failed (the mix's sweep tries again).
    await runners.pods.delete(name, { gracePeriodSeconds: 0 }).catch((error: unknown) => console.log(`cleanup of ${name}: ${String(error)}`));
  }
});

test('the production mix — concurrent writes, deletes and reads on both namespaces, with idle gaps — gets no HTTP 400', { skip, timeout: 30 * 60_000 }, async () => {
  const api = real!;
  const { runners, sandboxes } = clients(api);
  const workers = api.workers ?? 4;
  const rounds = api.rounds ?? 5;
  const gaps = api.idleGapsSeconds ?? [];
  const refused: string[] = [];
  const failed: string[] = [];
  const done = { requests: 0 };
  /** Each request through the module's client. A failure is recorded — an HTTP 400 with its message (its body) — and the mix goes on. */
  const call = async <T>(what: Promise<T>): Promise<T | undefined> => {
    done.requests += 1;
    try {
      return await what;
    } catch (error) {
      (error instanceof KubeApiError && error.status === 400 ? refused : failed).push(String(error));
      return undefined;
    }
  };
  const jitter = () => pause(Math.floor(Math.random() * 15));

  /** One worker's round: a claim and its Pod written, read back, listed, deleted by UID and read again at once. */
  const round = async (kube: KubeHttpClient | SandboxKubeClient, prefix: string, worker: number, index: number) => {
    const name = `kube400-${RUN}-${prefix}-${worker}-${index}`;
    const claimName = `${name}-data`;
    const madeClaim = await call(kube.persistentVolumeClaims.create(claim(claimName)));
    await jitter();
    const madePod = await call(kube.pods.create(pod(name, { unscheduled: true }, claimName)));
    await call(kube.pods.get(name));
    await call(kube.persistentVolumeClaims.get(claimName));
    await jitter();
    await call(kube.pods.list({ labelSelector: SELECTOR }));
    if ('secrets' in kube) {
      const secretName = `${name}-token`;
      const secret: Secret = { apiVersion: 'v1', kind: 'Secret', metadata: { name: secretName, labels: LABELS }, type: 'Opaque', data: { token: Buffer.from(name).toString('base64') } };
      const madeSecret = await call(kube.secrets.create(secret));
      await call(kube.secrets.get(secretName));
      if (madePod) {
        await call(kube.pods.patch(name, [
          { op: 'test', path: '/metadata/uid', value: madePod.metadata.uid },
          { op: 'replace', path: '/metadata/annotations/kube400.orbit.dev~1padding', value: 'patched' },
        ]));
      }
      await call(kube.secrets.delete(secretName, madeSecret ? { uid: madeSecret.metadata.uid } : undefined));
    }
    await call(kube.pods.delete(name, { ...(madePod ? { uid: madePod.metadata.uid } : {}), gracePeriodSeconds: 0 }));
    await call(kube.pods.get(name));
    await jitter();
    await call(kube.persistentVolumeClaims.delete(claimName, madeClaim ? { uid: madeClaim.metadata.uid } : undefined));
    await call(kube.persistentVolumeClaims.get(claimName));
  };
  const phase = (index: number) =>
    Promise.all(
      Array.from({ length: workers }, (_, worker) => [
        (async () => {
          for (let r = 0; r < rounds; r += 1) await round(runners, `p${index}r`, worker, r);
        })(),
        (async () => {
          for (let r = 0; r < rounds; r += 1) await round(sandboxes, `p${index}s`, worker, r);
        })(),
      ]).flat(),
    );

  const started = Date.now();
  const { connections, requests } = await counted(async () => {
    await phase(0);
    for (const [index, seconds] of gaps.entries()) {
      await pause(seconds * 1000);
      await phase(index + 1);
    }
  }).finally(async () => {
    await sweep(runners);
    await sweep(sandboxes);
  });
  console.log(
    `real API server mix: ${done.requests} requests (${requests} sent, gaps ${JSON.stringify(gaps)} s) over ${connections} new connections ` +
      `in ${((Date.now() - started) / 1000).toFixed(1)} s; HTTP 400: ${refused.length}; other failures: ${failed.length}`,
  );
  assert.deepEqual(refused, [], 'no request is refused as malformed');
  assert.deepEqual(failed, [], 'and none fails otherwise');
});
