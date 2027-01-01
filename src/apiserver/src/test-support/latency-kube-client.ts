import type { KubeCreateOptions, KubeResource, ManagedKubeClient } from '../managed-runners/kube-client';

/** One request as the wrapped client sent it: when it left (ms since `startedAt`), and when its answer came back. */
export interface TimedKubeCall {
  /** `get`, `create`, `dryRunCreate`, `delete`, `list`, `patch`, `getPersistentVolume`, `listVolumeAttachments`. */
  op: string;
  /** The resource (`pods`, `secrets`, `driveSecrets`, `persistentvolumeclaims`, `configMaps`, `persistentvolumes`, `volumeattachments`). */
  kind: string;
  name?: string;
  sentAt: number;
  answeredAt?: number;
}

/** How long one request takes the API server to answer, by what it is. */
export type KubeLatencyModel = (call: { op: string; kind: string }) => number;

/**
 * Production-like latencies of the managed runners' Kubernetes API (orbit-ws03's k3s, from the apiserver host), as
 * measured read-only on 2026-12-14 (task 35EPwBtVH0xjpZmlN8o9x):
 *
 *   - a read (GET or LIST) on a new TLS connection, which every request opened before the transport kept its
 *     connections: p50 22-75 ms, p99 85-155 ms over 240 GETs at 07:18-07:23Z; 80 ms here;
 *   - a write: k3s keeps its objects in kine over SQLite, whose writes were logged as Slow SQL at 1.0-1.25 s eight
 *     times in the 20 minutes around the measured signup; 400 ms here;
 *   - a Pod create (dry run or real) also waits for the admission webhook, which the API server calls at
 *     https://orbitd.io/api/managed-runner/admission: the dry run 200 ms here, the real create 600 ms.
 */
export const PRODUCTION_LIKE_KUBE_LATENCY: KubeLatencyModel = ({ op, kind }) => {
  if (op === 'dryRunCreate') return 200;
  if (op === 'create' && kind === 'pods') return 600;
  if (op === 'create' || op === 'delete' || op === 'patch') return 400;
  return 80;
};

/**
 * `client` with every request delayed by `model`'s latency before it reaches the (fake) API server, and recorded with
 * the time it was sent and answered, so that a spec can measure a pass the way production times it and see which
 * requests ran one after another and which side by side. Nothing else about the client changes.
 */
export function latencyKubeClient(client: ManagedKubeClient, model: KubeLatencyModel, startedAt = Date.now()) {
  const calls: TimedKubeCall[] = [];
  const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  async function timed<T>(op: string, kind: string, name: string | undefined, send: () => Promise<T>): Promise<T> {
    const call: TimedKubeCall = { op, kind, ...(name !== undefined ? { name } : {}), sentAt: Date.now() - startedAt };
    calls.push(call);
    await sleep(model({ op, kind }));
    try {
      return await send();
    } finally {
      call.answeredAt = Date.now() - startedAt;
    }
  }
  function resource<R extends Partial<KubeResource<T>>, T extends { metadata: { name: string } }>(kind: string, inner: R): R {
    const wrapped: Partial<KubeResource<T>> & Record<string, unknown> = { ...inner };
    if (inner.get) wrapped.get = (name) => timed('get', kind, name, () => inner.get!(name));
    if (inner.create) {
      wrapped.create = (object: T, options?: KubeCreateOptions) =>
        timed(options?.dryRun ? 'dryRunCreate' : 'create', kind, object.metadata.name, () => inner.create!(object, options));
    }
    if (inner.delete) wrapped.delete = (name, options) => timed('delete', kind, name, () => inner.delete!(name, options));
    if (inner.list) wrapped.list = (options) => timed('list', kind, undefined, () => inner.list!(options));
    const patch = (inner as { patch?: (name: string, operations: unknown) => Promise<unknown> }).patch;
    if (patch) wrapped.patch = (name: string, operations: unknown) => timed('patch', kind, name, () => patch.call(inner, name, operations));
    return wrapped as unknown as R;
  }
  const wrapped: ManagedKubeClient = {
    namespace: client.namespace,
    persistentVolumeClaims: resource('persistentvolumeclaims', client.persistentVolumeClaims),
    secrets: resource('secrets', client.secrets),
    ...(client.driveSecrets ? { driveSecrets: resource('driveSecrets', client.driveSecrets) } : {}),
    pods: resource('pods', client.pods),
    configMaps: resource('configMaps', client.configMaps),
    daemonRecords: resource('daemonRecords', client.daemonRecords),
    getPersistentVolume: (name) => timed('getPersistentVolume', 'persistentvolumes', name, () => client.getPersistentVolume(name)),
    listEvents: (fieldSelector) => timed('listEvents', 'events', undefined, () => client.listEvents(fieldSelector)),
    listVolumeAttachments: () => timed('listVolumeAttachments', 'volumeattachments', undefined, () => client.listVolumeAttachments()),
    growPersistentVolumeClaim: (name, uid, storage) => timed('patch', 'persistentvolumeclaims', name, () => client.growPersistentVolumeClaim(name, uid, storage)),
    ...(client.patchPersistentVolume
      ? { patchPersistentVolume: (name: string, operations: Parameters<NonNullable<ManagedKubeClient['patchPersistentVolume']>>[1]) =>
          timed('patch', 'persistentvolumes', name, () => client.patchPersistentVolume!(name, operations)) }
      : {}),
  };
  return { client: wrapped, calls, now: () => Date.now() - startedAt };
}
