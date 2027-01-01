/**
 * The narrow Kubernetes surface KubernetesBackend (kubernetes-backend.ts) uses: PVCs, Secrets and
 * Pods in the one configured namespace (get, create, delete, list, watch), and a JSON Patch of a Pod,
 * which takes the manager's own stop-report finalizer off once the Pod's stop is recorded; a read of
 * a PV, whose CSI volume handle is part of a data volume's identity; a list of VolumeAttachments,
 * which says whether that volume is still attached to a node; and a read of a ConfigMap, the only
 * way a fencing receipt or a storage daemon's record reaches the manager (it can read one, never write one); and a list
 * of the namespace's events, in which the kubelet says why a VM-shaped Pod's volume does not mount. With the pool of blank volumes on
 * (docs/managed-runner-volume-pool.md), one cluster-scoped write besides: a JSON Patch of a pool PV's claimRef, which
 * reserves it for one mapping's fixed-name claim and which the admission guard admits for nothing else. Nothing more —
 * no exec, no node or storage administration.
 *
 * Two implementations: `kube-http-client.ts`, constructed only when the feature is enabled and an
 * explicit context and namespace are configured; and the test fake in
 * `test-support/fake-kube-client.ts`. KubernetesBackend is written against this interface alone, and
 * the manager against the run backend's (managed-runner-backend.ts).
 *
 * Orbit Cloud sandboxes have a client of their own, `SandboxKubeClient` below, bound to the profile's
 * sandbox context and namespace (docs/sandbox-design.md §4.1). It is the only one with exec, so the
 * runners' client above cannot exec into a runner Pod.
 */

export interface KubeObjectMeta {
  name: string;
  namespace?: string;
  uid?: string;
  resourceVersion?: string;
  creationTimestamp?: string;
  deletionTimestamp?: string;
  /** What is still to happen before a deleted object goes; while any is listed it stays. */
  finalizers?: string[];
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  ownerReferences?: Array<{ apiVersion: string; kind: string; name: string; uid: string }>;
}

export interface PersistentVolumeClaim {
  apiVersion: 'v1';
  kind: 'PersistentVolumeClaim';
  metadata: KubeObjectMeta;
  spec: {
    storageClassName?: string;
    accessModes?: string[];
    volumeMode?: string;
    resources?: { requests?: { storage?: string } };
    /** Another claim of the namespace this one starts as a copy of (a CSI volume clone). */
    dataSource?: { kind: 'PersistentVolumeClaim'; name: string };
    volumeName?: string;
  };
  status?: { phase?: string; capacity?: { storage?: string } };
}

export interface PersistentVolume {
  apiVersion: 'v1';
  kind: 'PersistentVolume';
  metadata: KubeObjectMeta;
  spec: {
    storageClassName?: string;
    claimRef?: { kind?: string; apiVersion?: string; namespace?: string; name?: string; uid?: string; resourceVersion?: string };
    /** Ceph-CSI states the RBD `pool` and `imageName` in `volumeAttributes`. */
    csi?: { driver?: string; volumeHandle?: string; volumeAttributes?: Record<string, string> };
    persistentVolumeReclaimPolicy?: string;
    /** The volume's size: the CSI resizer raises it once it has grown the image behind a claim asking for more. */
    capacity?: { storage?: string };
  };
  status?: { phase?: string };
}

export interface Secret {
  apiVersion: 'v1';
  kind: 'Secret';
  metadata: KubeObjectMeta;
  type?: string;
  immutable?: boolean;
  /** Base64, as the API stores it. */
  data?: Record<string, string>;
}

/** One container's state as the kubelet reports it: exactly one of the three is set. */
export interface PodContainerStatus {
  name: string;
  state?: {
    /** `message` is the kubelet's, as for an image it cannot pull. */
    waiting?: { reason?: string; message?: string };
    running?: { startedAt?: string };
    /** `message` is the container's termination message (what it wrote to /dev/termination-log). */
    terminated?: { exitCode?: number; reason?: string; message?: string; startedAt?: string; finishedAt?: string };
  };
}

export interface PodCondition {
  type: string;
  status: string;
  reason?: string;
  /** For people: the scheduler's "0/1 nodes are available: 1 Insufficient cpu.", which changes between releases. */
  message?: string;
  /** When `status` last changed: for `PodScheduled` `False`, when the Pod first had no room (§16.11). */
  lastTransitionTime?: string;
}

export interface Pod {
  apiVersion: 'v1';
  kind: 'Pod';
  metadata: KubeObjectMeta;
  spec: {
    nodeName?: string;
    volumes?: Array<{ name: string; persistentVolumeClaim?: { claimName: string; readOnly?: boolean }; [key: string]: unknown }>;
    [key: string]: unknown;
  };
  status?: {
    phase?: string;
    startTime?: string;
    /** The Pod's address on the cluster's pod network, once it has one. */
    podIP?: string;
    reason?: string;
    /** The kubelet's sentence beside `reason`, as for an eviction: which resource ran out. */
    message?: string;
    conditions?: PodCondition[];
    initContainerStatuses?: PodContainerStatus[];
    containerStatuses?: PodContainerStatus[];
  };
}

/** A volume attached, or being attached or detached, to a node (storage.k8s.io/v1, cluster-scoped). */
export interface VolumeAttachment {
  apiVersion: 'storage.k8s.io/v1';
  kind: 'VolumeAttachment';
  metadata: KubeObjectMeta;
  spec: { attacher?: string; nodeName?: string; source: { persistentVolumeName?: string } };
  status?: { attached?: boolean };
}

export interface ConfigMap {
  apiVersion: 'v1';
  kind: 'ConfigMap';
  metadata: KubeObjectMeta;
  data?: Record<string, string>;
}

/** A label selector as a NetworkPolicy states one: exact labels only. */
export interface KubeLabelSelector {
  matchLabels?: Record<string, string>;
}

/** One peer of a NetworkPolicy rule (networking.k8s.io/v1). */
export interface NetworkPolicyPeer {
  namespaceSelector?: KubeLabelSelector;
  podSelector?: KubeLabelSelector;
  ipBlock?: { cidr: string; except?: string[] };
}

/** A NetworkPolicy (networking.k8s.io/v1), as far as the sandbox manager writes one: the mount's peer (sandbox-mount-direct.ts). */
export interface NetworkPolicy {
  apiVersion: 'networking.k8s.io/v1';
  kind: 'NetworkPolicy';
  metadata: KubeObjectMeta;
  spec: {
    podSelector: KubeLabelSelector;
    policyTypes: Array<'Ingress' | 'Egress'>;
    ingress?: Array<{ from?: NetworkPolicyPeer[]; ports?: Array<{ protocol?: string; port?: number }> }>;
    egress?: Array<{ to?: NetworkPolicyPeer[]; ports?: Array<{ protocol?: string; port?: number }> }>;
  };
}

/**
 * One event of the core group (`v1` Event), as `events: list` answers it: what a volume's attach or mount failure, a
 * pull and a scheduling attempt are told in (docs/sandbox-design.md §16.12). Only what a stuck Pod's failure reads.
 */
export interface KubeEvent {
  apiVersion?: string;
  kind?: 'Event';
  metadata: KubeObjectMeta;
  involvedObject?: { kind?: string; name?: string; uid?: string };
  /** `Normal` or `Warning`. */
  type?: string;
  reason?: string;
  message?: string;
  /** Who reported it; `host` is a node's name. */
  source?: { component?: string; host?: string };
  /** The node or controller instance that reported it, as newer reporters fill it. */
  reportingInstance?: string;
  firstTimestamp?: string;
  lastTimestamp?: string;
  eventTime?: string;
  series?: { count?: number; lastObservedTime?: string };
}

export type KubeObject = PersistentVolumeClaim | PersistentVolume | Secret | Pod | ConfigMap | NetworkPolicy;

export interface KubeWatchEvent<T> {
  type: 'ADDED' | 'MODIFIED' | 'DELETED' | 'BOOKMARK' | 'ERROR';
  object: T;
}

/** An open watch. `done` settles when it ends, by `stop()` or by the server closing it. */
export interface KubeWatch {
  stop(): void;
  readonly done: Promise<void>;
}

export interface KubeDeleteOptions {
  /** Delete only the object with this UID: a successor under the same name is never deleted. */
  uid?: string;
  /** How long the kubelet gives the Pod's containers between SIGTERM and SIGKILL. Absent: the object's own. */
  gracePeriodSeconds?: number;
  /** `dryRun=All`: admission runs and answers, nothing is deleted. */
  dryRun?: boolean;
}

export interface KubeCreateOptions {
  /** `dryRun=All`: admission runs and answers, nothing is stored. */
  dryRun?: boolean;
}

/** One namespaced resource of the configured namespace. */
export interface KubeResource<T> {
  /** The object, or null when the API answers 404. */
  get(name: string): Promise<T | null>;
  create(object: T, options?: KubeCreateOptions): Promise<T>;
  /** Resolves once the API accepted the deletion; a 404 resolves too (already gone). */
  delete(name: string, options?: KubeDeleteOptions): Promise<void>;
  list(options?: { labelSelector?: string }): Promise<T[]>;
  watch(
    options: { labelSelector?: string; resourceVersion?: string },
    onEvent: (event: KubeWatchEvent<T>) => void,
  ): KubeWatch;
}

/** One JSON Patch operation (RFC 6902): a Pod's patch tests and removes, a pool PV's and a sandbox claim's test and replace. */
export interface JsonPatchOperation {
  op: 'test' | 'remove' | 'replace';
  path: string;
  value?: unknown;
}

/** The Pods of the namespace: a resource like the others, and a patch of one. */
export interface KubePods extends KubeResource<Pod> {
  /**
   * Apply `operations` to the Pod `name` (`application/json-patch+json`). The API server applies
   * them all or none; a `test` that does not hold is refused, nothing changed.
   */
  patch(name: string, operations: JsonPatchOperation[]): Promise<Pod>;
}

export interface ManagedKubeClient {
  /** The one namespace every resource below is addressed in. */
  readonly namespace: string;
  readonly persistentVolumeClaims: KubeResource<PersistentVolumeClaim>;
  readonly secrets: KubeResource<Secret>;
  /**
   * The Secrets of the profile's files namespace (`files.namespace`), where the manager writes each generation's
   * mount credential for the Drive CSI plugin; absent when the profile has no drive.
   */
  readonly driveSecrets?: Pick<KubeResource<Secret>, 'get' | 'create' | 'delete'>;
  readonly pods: KubePods;
  /** Read-only: where an operator leaves a fencing receipt (managed-runner-fencing.ts). */
  readonly configMaps: Pick<KubeResource<ConfigMap>, 'get'>;
  /** Read-only, in the `blk.orbit.dev` node plugin's namespace: its storage daemon records (managed-runner-fencing.ts). */
  readonly daemonRecords: Pick<KubeResource<ConfigMap>, 'get'>;
  /** Read-only: the namespace's events that `fieldSelector` selects, e.g. `involvedObject.uid=<a Pod's uid>`. */
  listEvents(fieldSelector: string): Promise<KubeEvent[]>;
  /** Read-only and cluster-scoped: the PV a bound claim names, or null on 404. */
  getPersistentVolume(name: string): Promise<PersistentVolume | null>;
  /** Read-only and cluster-scoped: every VolumeAttachment, whatever its node or volume. */
  listVolumeAttachments(): Promise<VolumeAttachment[]>;
  /**
   * Cluster-scoped: a JSON Patch of the PV `name`, all operations or none. The manager's only uses are reserving a pool
   * PV's claimRef for one mapping's claim (managed-volume-pool.ts) and, for a purged account's runner, changing its PV's
   * reclaim policy to Delete (kubernetes-backend.ts `deleteVolume`); the admission guard refuses it any other change, and
   * any other PV.
   */
  patchPersistentVolume?(name: string, operations: JsonPatchOperation[]): Promise<PersistentVolume>;
  /**
   * Raise the claim `name`'s requested storage to `storage` (a JSON Patch that tests the claim's `uid` first, so only
   * the claim that was read is changed): a runner resized to more cores, before its next Pod mounts the volume. The
   * CSI resizer grows the RBD image and the PV, and the kubelet the filesystem at the mount. Needs `patch` on
   * persistentvolumeclaims and a StorageClass with `allowVolumeExpansion: true`; refused 403 without either.
   */
  growPersistentVolumeClaim(name: string, uid: string, storage: string): Promise<PersistentVolumeClaim>;
}

/** One exec in a Pod (`pods/exec`). */
export interface KubeExecOptions {
  command: string[];
  /** The container, when the Pod has more than one. */
  container?: string;
  /** Open a stdin stream; `write` and `closeStdin` need it. */
  stdin?: boolean;
  /** Allocate a pty: stderr is then merged into stdout, and `resize` has something to resize. */
  tty?: boolean;
  onStdout?: (chunk: Buffer) => void;
  onStderr?: (chunk: Buffer) => void;
}

/** An open exec. */
export interface KubeExec {
  /** Resolves once the bytes have left for the API server: awaiting it is the backpressure. */
  write(data: Buffer): Promise<void>;
  /** End of input: the command reads EOF, and its output keeps coming. */
  closeStdin(): void;
  resize(columns: number, rows: number): void;
  /** Stop and restart reading from the API server, for a consumer that cannot keep up. */
  pause(): void;
  resume(): void;
  /** Drop the connection. What becomes of the command is up to what runs it (the sandbox's supervisor keeps it). */
  close(): void;
  /**
   * The command's exit code, as the API server reports it. Rejects `KubeApiError` when the API reports
   * that the command could not be run, and `KubeAmbiguousError` when the connection ends with no status:
   * the command may still be running.
   */
  readonly done: Promise<{ exitCode: number }>;
}

/**
 * The surface the sandbox manager uses, in the sandbox namespace alone: PVCs (create, get, list,
 * delete), Pods (create, get, list, watch, delete) and `pods/exec`. Its Role needs `pods/exec` with
 * both `get` and `create` for a WebSocket exec (docs/sandbox-design.md §14 T1, Q7). Beside them one
 * cluster-scoped reads its ClusterRole grants (deploy/managed-runner/sandbox/manager-rbac.json): the
 * VolumeAttachments, which a wake waits on until the volume's previous attachment is gone (§4.2), and
 * the profile's RuntimeClass and StorageClass by name, which the readiness check reads every minute (§3). And the
 * namespace's events, listed by a field selector (`events: list` and nothing else, §4.1, §16.12): a stuck Pod's
 * failure quotes its latest one. And, for a mount's direct path, its peer NetworkPolicy (get, list, create, delete),
 * which the admission webhook bounds to that one policy (docs/sandbox-worktree-mount-plan.md §6.13.6).
 */
export interface SandboxNode {
  metadata: KubeObjectMeta;
  status?: { conditions?: { type: string; status: string }[]; allocatable?: Record<string, string> };
}

export interface SandboxKubeClient {
  getNode(name: string): Promise<SandboxNode | null>;
  readonly namespace: string;
  readonly persistentVolumeClaims: Pick<KubeResource<PersistentVolumeClaim>, 'create' | 'get' | 'list' | 'delete'>;
  /**
   * Raise the claim `name`'s requested storage to `storage` (a JSON Patch that tests the claim's `uid` first, so only
   * the claim that was read is changed). The CSI resizer grows the RBD image, and the kubelet grows the filesystem when
   * a Pod next mounts it (docs/sandbox-design.md S26). The namespace's quota counts the larger request: a refusal is
   * 403 "exceeded quota". The Role needs `patch` on persistentvolumeclaims.
   */
  growPersistentVolumeClaim(name: string, uid: string, storage: string): Promise<PersistentVolumeClaim>;
  readonly pods: Pick<KubeResource<Pod>, 'create' | 'get' | 'list' | 'watch' | 'delete'>;
  /** Resolves once the stream is open. Rejects as `KubeApiError` when the API refuses it (403, 404, a Pod not running). */
  exec(pod: string, options: KubeExecOptions): Promise<KubeExec>;
  /** Read-only and cluster-scoped: every VolumeAttachment, whatever its node or volume. */
  listVolumeAttachments(): Promise<VolumeAttachment[]>;
  /** Read-only and cluster-scoped: whether the RuntimeClass of that name exists. */
  runtimeClassExists(name: string): Promise<boolean>;
  /** Read-only and cluster-scoped: whether the StorageClass of that name exists. */
  storageClassExists(name: string): Promise<boolean>;
  /** The sandbox namespace's events that `fieldSelector` selects, e.g. `involvedObject.uid=<a Pod's uid>`. */
  listEvents(fieldSelector: string): Promise<KubeEvent[]>;
  /**
   * The mounts' peer policies (`mount-peer-<sandbox id>`, sandbox-mount-direct.ts), the only NetworkPolicies the
   * manager writes; the admission webhook refuses it any other (docs/sandbox-worktree-mount-plan.md §6.13.6).
   */
  readonly networkPolicies: Pick<KubeResource<NetworkPolicy>, 'get' | 'create' | 'list' | 'delete'>;
}

/**
 * What a sandbox's run Pod says about itself, for LOST detection (docs/sandbox-design.md §6: "its Pod
 * is gone or failed under it"). `GONE`: no Pod, or a successor under the same name. `ENDED`: its
 * containers stopped for good. `TERMINATING`: someone is deleting it. `UNKNOWN`: the node does not
 * report, which is no proof that it is lost.
 */
export type SandboxPodState =
  | { state: 'GONE' }
  | { state: 'ENDED'; phase: 'Succeeded' | 'Failed'; reason?: string; message?: string; exitCode?: number }
  | { state: 'TERMINATING' }
  | { state: 'PENDING' }
  | { state: 'RUNNING' }
  | { state: 'UNKNOWN' };

/** `pod` is what `pods.get` or a watch answered (null: not there, or DELETED); `uid` the Pod the row expects. */
export function sandboxPodState(pod: Pod | null, uid?: string): SandboxPodState {
  if (!pod || (uid !== undefined && pod.metadata.uid !== uid)) return { state: 'GONE' };
  const phase = pod.status?.phase;
  if (phase === 'Succeeded' || phase === 'Failed') {
    const terminated = pod.status?.containerStatuses?.find((c) => c.state?.terminated)?.state?.terminated;
    const reason = pod.status?.reason ?? terminated?.reason;
    return {
      state: 'ENDED',
      phase,
      ...(reason ? { reason } : {}),
      ...(pod.status?.message ? { message: pod.status.message } : {}),
      ...(terminated?.exitCode !== undefined ? { exitCode: terminated.exitCode } : {}),
    };
  }
  if (pod.metadata.deletionTimestamp) return { state: 'TERMINATING' };
  if (phase === 'Running') return { state: 'RUNNING' };
  if (phase === 'Unknown') return { state: 'UNKNOWN' };
  return { state: 'PENDING' };
}

/**
 * The API answered, and said no — or said the object already exists (409). Definite: whatever was
 * asked did not happen, except a 409 AlreadyExists, which says an object of that name is there.
 */
export class KubeApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
    this.name = 'KubeApiError';
  }
}

/**
 * No definite answer: a timeout, a dropped connection, or a gateway/server error after the request
 * may have been applied. A write that ends this way has to be read back by name and compared
 * before anything is retried.
 */
export class KubeAmbiguousError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KubeAmbiguousError';
  }
}

/**
 * No request reached the API server: the connection could not be made — refused, reset or timed out
 * before the TLS session was up, a name that does not resolve. Nothing was applied, so nothing has to
 * be read back; it is still no answer, and transient like any ambiguous error. The manager tells it
 * apart: an API server that cannot be reached at all spends no provisioning attempt
 * (managed-runner-manager.ts, `unreachable`).
 */
export class KubeUnreachableError extends KubeAmbiguousError {
  constructor(message: string) {
    super(message);
    this.name = 'KubeUnreachableError';
  }
}

/**
 * Whether an error is transient: worth another attempt later, once a write that may have taken
 * effect has been read back. Throttling (429) and server errors are; every other answer is definite.
 */
export function isRetryableKubeError(error: unknown): boolean {
  if (error instanceof KubeAmbiguousError) return true;
  return error instanceof KubeApiError && (error.status === 429 || error.status >= 500);
}
