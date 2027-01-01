import { randomUUID } from 'node:crypto';

import {
  KubeAmbiguousError,
  KubeApiError,
  KubeUnreachableError,
  type ConfigMap,
  type JsonPatchOperation,
  type KubeEvent,
  type KubeExec,
  type KubeExecOptions,
  type KubeObject,
  type KubePods,
  type KubeResource,
  type KubeWatchEvent,
  type ManagedKubeClient,
  type NetworkPolicy,
  type PersistentVolume,
  type PersistentVolumeClaim,
  type Pod,
  type SandboxKubeClient,
  type Secret,
  type VolumeAttachment,
} from '../managed-runners/kube-client';
import type { PodAdmissionRequest, VolumeAdmissionRequest } from '../managed-runners/managed-runner-admission';
import type { PolicyAdmissionRequest } from '../managed-runners/sandbox-mount-direct';
import { quantityUnits } from '../managed-runners/managed-runner-capacity';
import { BLK_NAMESPACE, isManagedVmPod, podTerminated, storageDaemonRecordName } from '../managed-runners/managed-runner-resources';
import { TEST_MANAGER_USERNAME } from './managed-runner-profile.fixture';

/**
 * An in-memory Kubernetes namespace for managed runner tests: the resources the manager uses, plus
 * the PVs claims bind to and the VolumeAttachments of the volumes Pods use. Several clients —
 * several manager replicas — share one cluster.
 *
 * What it imitates of the API server: one object per name (a second create is 409 AlreadyExists),
 * server-assigned UIDs, delete preconditions by UID, label-selected list and watch, dry-run creates,
 * a JSON Patch of a Pod (`test` and `remove`, all or nothing), finalizers on Pods (a deleted Pod
 * with one stays, deletion stamped, until the last is removed), and — once a test installs one — a
 * validating admission webhook every Pod create, update and patch passes through, with
 * `failurePolicy: Fail` (a webhook that throws refuses the Pod). What a test scripts: binding (a
 * claim binds to a fresh CSI-backed PV at once unless `autoBind` is off), the phase a Pod is created
 * in, the kubelet (it reports a deleted Pod's containers stopped at once unless
 * `kubeletReportsDeletions` is off, and a Pod without a finalizer goes as soon as it is deleted),
 * attachment (a Pod's volume is attached to its node when it is stored, and detached when the last
 * Pod using it is gone unless `autoDetach` is off), and faults — a create that commits and then
 * times out, one that times out without committing, a server error, or an API server that cannot be
 * reached — consumed in order by the matching call.
 *
 * The `blk.orbit.dev` node plugin, for a VM-shaped Pod, whose volume is never attached: it writes the
 * generation's daemon record when the Pod is placed, and judges it STOPPED once the Pod is gone, unless
 * `blkPlugin` is off and the test writes the records (`plant('daemonrecords', …)`).
 *
 * The PV controller, as far as the pool of blank volumes (docs/managed-runner-volume-pool.md) needs it: a claim that
 * names a PV (`spec.volumeName`) binds to it when the PV is free or reserved for that claim (claimRef name and
 * namespace, no other UID), and stays Pending otherwise, also after a later patch reserves it; a deleted claim's PV is
 * Released, its claimRef kept (every PV here is Retained); a patch of a PV's claimRef (`patchPersistentVolume`) that
 * leaves no UID makes it Available for the claim it names. With `volumeAdmission` installed, the manager's own claim
 * deletes and PV patches pass through it first, as the guard's second configuration sends only the manager's
 * (`volumeAdmissionUsername`, its `matchConditions`).
 *
 * `sandboxClient()` is the sandbox manager's client of the same cluster, with `pods/exec`: each exec
 * is kept in `execs`, and the test plays the command's side (`onExec`). For a stuck or unschedulable
 * Pod (docs/sandbox-design.md §16.11, §16.12) a test also scripts the scheduler (`scheduler`: a new
 * Pod is left Pending and unplaced with a `PodScheduled` condition of its reason, message and time,
 * until `place`), a placed Pod's containers left waiting (`holdContainers`), and the namespace's
 * events (`addEvent`), which the client lists by field selector, or is refused 403 (`eventsRefused`).
 */

/** `drivesecrets`: the Secrets of the files namespace, where the manager writes mount credentials (`driveSecrets`). */
/** `daemonrecords`: the ConfigMaps of the `blk.orbit.dev` node plugin's namespace, which it alone writes (`daemonRecords`). */
type Kind = 'persistentvolumeclaims' | 'secrets' | 'drivesecrets' | 'pods' | 'configmaps' | 'daemonrecords' | 'networkpolicies';
export type FakeKubeOp =
  | 'get'
  | 'create'
  | 'dryRunCreate'
  | 'delete'
  | 'patch'
  | 'list'
  | 'watch'
  | 'getPersistentVolume'
  | 'patchPersistentVolume'
  | 'listVolumeAttachments'
  | 'getClusterClass'
  | 'exec'
  | 'listEvents';

/** One exec the fake opened: what the client sent, and the command's side of the stream for the test to play. */
export interface FakeExec {
  pod: string;
  command: string[];
  tty: boolean;
  stdin: Buffer[];
  stdinClosed: boolean;
  resizes: Array<{ columns: number; rows: number }>;
  /** The client dropped the connection. */
  closed: boolean;
  stdout(data: string | Buffer): void;
  stderr(data: string | Buffer): void;
  exit(exitCode: number): void;
  /** The connection is lost with no status. */
  lose(): void;
}

/** The installed admission webhook: refused, it says why. Throwing is the webhook failing. */
export type FakeAdmissionWebhook = (request: PodAdmissionRequest) => Promise<{ allowed: boolean; message?: string }>;
/** The guard's second configuration: the manager's claim deletes and PV updates (docs/managed-runner-volume-pool.md). */
export type FakeVolumeAdmissionWebhook = (request: VolumeAdmissionRequest) => Promise<{ allowed: boolean; message?: string }>;
/** The webhook NetworkPolicy creates and deletes pass through (docs/sandbox-worktree-mount-plan.md §6.13.6). */
export type FakePolicyAdmissionWebhook = (request: PolicyAdmissionRequest) => Promise<{ allowed: boolean; message?: string }>;


/** The sizes a ResourceQuota bounds here: CPU and memory requests over Pods, storage requests over claims. */
type QuotaSize = 'requests.cpu' | 'requests.memory' | 'requests.storage';
const QUOTA_SIZES: Partial<Record<Kind, QuotaSize[]>> = { pods: ['requests.cpu', 'requests.memory'], persistentvolumeclaims: ['requests.storage'] };

/** A quantity in the units the quota counts a size in: thousandths of a core, or bytes. */
function quotaUnits(size: QuotaSize, quantity: string | undefined): number {
  return quantity ? (quantityUnits(quantity, size === 'requests.cpu' ? 'milli' : 'unit') ?? 0) : 0;
}

/** What one object asks of a size: a claim's storage; a Pod's containers together, or its largest init container. */
function quotaSizeOf(size: QuotaSize, object: KubeObject): number {
  if (size === 'requests.storage') return quotaUnits(size, (object as unknown as PersistentVolumeClaim).spec?.resources?.requests?.storage);
  const resource = size === 'requests.cpu' ? 'cpu' : 'memory';
  const spec = (object as unknown as { spec?: Record<'containers' | 'initContainers', Array<{ resources?: { requests?: Record<string, string> } }> | undefined> }).spec;
  const asked = (list: 'containers' | 'initContainers') => (spec?.[list] ?? []).map((c) => quotaUnits(size, c.resources?.requests?.[resource]));
  return Math.max(asked('containers').reduce((sum, n) => sum + n, 0), ...asked('initContainers'));
}

/** The name the fake API server gives the webhook in its refusals, as a ValidatingWebhookConfiguration would. */
export const FAKE_ADMISSION_WEBHOOK_NAME = 'pods.managed-runner.orbit.dev';

export interface FakeKubeFault {
  op: FakeKubeOp;
  kind?: Kind;
  /**
   * `commit-then-timeout`: the object is stored, and the caller is told nothing definite.
   * `timeout`: nothing is stored, and the caller is told nothing definite.
   * `status`: nothing is stored; the API answers `status`.
   * `unreachable`: nothing is stored; the API server could not be reached at all.
   */
  mode: 'commit-then-timeout' | 'timeout' | 'status' | 'unreachable';
  status?: number;
  /** How many matching calls it applies to; Infinity until cleared. Default 1. */
  times?: number;
}

export interface FakeKubeCall {
  op: FakeKubeOp;
  kind?: Kind;
  name?: string;
  /** A delete's grace, when it gave one. */
  gracePeriodSeconds?: number;
}

/** The creates `holdCreates` holds, by name, and the counts the test waits for (`holding`). */
interface HeldCreates {
  kind: Kind;
  waiting: Map<string, () => void>;
  watchers: Array<{ count: number; reached: () => void }>;
}

const clone = <T>(value: T): T => structuredClone(value);

export class FakeKubeCluster {
  readonly calls: FakeKubeCall[] = [];
  readonly persistentVolumes = new Map<string, PersistentVolume>();
  readonly volumeAttachments = new Map<string, VolumeAttachment>();
  /** Bind each new claim to a fresh PV at once. */
  autoBind = true;
  /** Detach a volume as soon as no stored Pod uses it. Off: it stays attached until `detach`. */
  autoDetach = true;
  /** Play the `blk.orbit.dev` node plugin's part of each VM-shaped Pod's daemon record. Off: nothing writes one. */
  blkPlugin = true;
  /** The phase a new Pod is stored in. */
  podPhase = 'Running';
  /** The node a new Pod is scheduled on. */
  podNode = 'node-a';
  /**
   * The scheduler. Null: a new Pod is placed on `podNode` at once. Set: a new Pod is stored Pending and placed on no
   * node, its `PodScheduled` condition `False` with this reason and message since `since()` (the Pod made then too),
   * until `place` places it, as a scheduler with no room for it leaves it. `pods`, if given, says which new Pods it
   * leaves so (by name); the others are placed.
   */
  scheduler: { reason: string; message: string; since: () => Date; pods?: (name: string) => boolean } | null = null;
  /** The namespace's events, as `events: list` reads them (`addEvent`). */
  readonly events: KubeEvent[] = [];
  /** `events: list` is refused 403, as under a Role without it. */
  eventsRefused = false;
  /**
   * The kubelet of a deleted Pod stops its containers at once and reports them stopped (exit 0, as a
   * runner that drained on SIGTERM ends). Off, it never does, as on a node that cannot answer.
   */
  kubeletReportsDeletions = true;
  /** The validating admission webhook Pod creates and updates pass through; none until installed. */
  admission?: FakeAdmissionWebhook;
  /** The one NetworkPolicy creates and deletes pass through; none until installed. */
  policyAdmission?: FakePolicyAdmissionWebhook;
  /** The one the manager's claim deletes and PV updates pass through; none until installed. */
  volumeAdmission?: FakeVolumeAdmissionWebhook;
  /** Whose requests `volumeAdmission` is sent: its configuration's `matchConditions` username. */
  volumeAdmissionUsername = TEST_MANAGER_USERNAME;
  /**
   * A ResourceQuota in the namespace: object counts, and sizes as quantities (`requests.cpu` and
   * `requests.memory` over Pods, `requests.storage` over claims), enforced on every create (dry runs
   * included) and on a claim's growth after the webhook, as the API server orders its admission. A create that would pass a
   * count or a size is refused 403 "exceeded quota", nothing stored. Pods in a terminal phase do not
   * count, as Kubernetes does not count them. None until set.
   */
  resourceQuota?: {
    name: string;
    hard: Partial<Record<'pods' | 'persistentvolumeclaims' | 'secrets', number>> & Partial<Record<QuotaSize, string>>;
  };
  /** The cluster's RuntimeClasses and StorageClasses by name, which `sandboxClient()` reads (§3's readiness). */
  readonly runtimeClasses = new Set<string>(['gvisor']);
  readonly storageClasses = new Set<string>(['sandbox-data-xfs']);
  /** The StorageClasses with `allowVolumeExpansion: true`: a claim of another is refused its growth. */
  readonly expandableClasses = new Set<string>(['sandbox-data-xfs', 'runner-data']);
  /** While set, a claim's growth is taken but the CSI resizer does not act on it: its PV keeps its size (`resize`). */
  resizerHeld = false;
  /** Every exec opened through `sandboxClient()`, in order. */
  readonly execs: FakeExec[] = [];
  /** Plays the command of each new exec; without it an exec stays open until the test ends it. */
  onExec?: (exec: FakeExec) => void;
  private readonly stores: Record<Kind, Map<string, KubeObject>> = {
    persistentvolumeclaims: new Map(),
    secrets: new Map(),
    drivesecrets: new Map(),
    pods: new Map(),
    configmaps: new Map(),
    daemonrecords: new Map(),
    networkpolicies: new Map(),
  };
  private faults: FakeKubeFault[] = [];
  private held?: HeldCreates;
  private version = 1;
  private readonly watchers: Array<{ kind: Kind; selector?: string; onEvent: (event: KubeWatchEvent<KubeObject>) => void }> = [];

  /** The files namespace, where a profile with the drive writes mount Secrets; none unless given. */
  constructor(readonly namespace = 'orbit-cloud-test', readonly filesNamespace?: string) {}

  /**
   * A client of this cluster, as one manager replica holds it. `delayMs` interleaves concurrent
   * callers; `username` is who the API server says is calling (the manager's identity by default).
   */
  client(options: { delayMs?: number; username?: string } = {}): ManagedKubeClient {
    const pause = async () => {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs ?? 0));
    };
    const username = options.username ?? TEST_MANAGER_USERNAME;
    const configMaps = this.resource<ConfigMap>('configmaps', pause, username);
    return {
      namespace: this.namespace,
      persistentVolumeClaims: this.resource<PersistentVolumeClaim>('persistentvolumeclaims', pause, username),
      secrets: this.resource<Secret>('secrets', pause, username),
      ...(this.filesNamespace ? { driveSecrets: this.resource<Secret>('drivesecrets', pause, username) } : {}),
      pods: this.pods(pause, username),
      configMaps: { get: configMaps.get },
      daemonRecords: { get: this.resource<ConfigMap>('daemonrecords', pause, username).get },
      getPersistentVolume: async (name) => {
        await pause();
        this.calls.push({ op: 'getPersistentVolume', name });
        this.fault('getPersistentVolume');
        const pv = this.persistentVolumes.get(name);
        return pv ? clone(pv) : null;
      },
      patchPersistentVolume: async (name, operations) => {
        await pause();
        this.calls.push({ op: 'patchPersistentVolume', name });
        this.fault('patchPersistentVolume');
        const before = this.persistentVolumes.get(name);
        if (!before) throw new KubeApiError(404, 'NotFound', `persistentvolumes "${name}" not found`);
        const after = applyPvPatch(before, operations);
        await this.admitVolume({ resource: 'persistentvolumes', operation: 'UPDATE', name, object: clone(after), oldObject: clone(before) }, username);
        after.metadata.resourceVersion = String(this.version++);
        // Reserved for a claim not yet bound (no UID): the PV controller makes it Available for that claim alone.
        if (after.spec.claimRef && !after.spec.claimRef.uid) after.status = { phase: 'Available' };
        this.persistentVolumes.set(name, after);
        this.bindReserved(after);
        return clone(after);
      },
      growPersistentVolumeClaim: async (name, uid, storage) => {
        this.calls.push({ op: 'patch', kind: 'persistentvolumeclaims', name });
        this.fault('patch', 'persistentvolumeclaims');
        const before = this.stores.persistentvolumeclaims.get(name) as PersistentVolumeClaim | undefined;
        if (!before) throw new KubeApiError(404, 'NotFound', `persistentvolumeclaims "${name}" not found`);
        if (before.metadata.uid !== uid) throw new KubeApiError(422, 'Invalid', 'the server rejected our request due to an error in our request: testing value /metadata/uid failed');
        const was = quotaUnits('requests.storage', before.spec.resources?.requests?.storage);
        if (quotaUnits('requests.storage', storage) < was) {
          throw new KubeApiError(422, 'Invalid', `PersistentVolumeClaim "${name}" is invalid: spec.resources.requests.storage: Forbidden: field can not be less than previous value`);
        }
        if (!this.expandableClasses.has(before.spec.storageClassName ?? '')) {
          throw new KubeApiError(403, 'Forbidden', `persistentvolumeclaims "${name}" is forbidden: only dynamically provisioned pvc can be resized and the storageclass that provisions the pvc must support resize`);
        }
        const after = clone(before);
        after.spec.resources = { ...after.spec.resources, requests: { ...after.spec.resources?.requests, storage } };
        this.enforceQuota('persistentvolumeclaims', after, true);
        after.metadata.resourceVersion = String(this.version++);
        this.stores.persistentvolumeclaims.set(name, after);
        // The CSI resizer grows the image and the PV at once, unless the test holds it; the filesystem is the kubelet's,
        // at the next mount.
        if (!this.resizerHeld) this.resize(name);
        return clone(this.stores.persistentvolumeclaims.get(name) as PersistentVolumeClaim);
      },
      listEvents: async (fieldSelector) => {
        this.calls.push({ op: 'listEvents' });
        this.fault('listEvents');
        if (this.eventsRefused) {
          throw new KubeApiError(403, 'Forbidden', `events is forbidden: User "${options.username ?? TEST_MANAGER_USERNAME}" cannot list resource "events" in API group "" in the namespace "${this.namespace}"`);
        }
        const terms = fieldSelector.split(',').map((term) => term.split('=').map((part) => part.trim()));
        const field = (event: KubeEvent, path: string): string | undefined =>
          path.split('.').reduce<unknown>((at, key) => (at && typeof at === 'object' ? (at as Record<string, unknown>)[key] : undefined), event) as string | undefined;
        return this.events.filter((event) => terms.every(([path, value]) => field(event, path) === value)).map((event) => clone(event));
      },
      listVolumeAttachments: async () => {
        await pause();
        this.calls.push({ op: 'listVolumeAttachments' });
        this.fault('listVolumeAttachments');
        return [...this.volumeAttachments.values()].map((va) => clone(va));
      },
    };
  }

  /** The sandbox manager's client of this cluster (construct the cluster with the sandbox namespace). */
  sandboxClient(options: { delayMs?: number; username?: string } = {}): SandboxKubeClient {
    const base = this.client(options);
    const policies = this.resource<NetworkPolicy>('networkpolicies', async () => undefined, options.username ?? TEST_MANAGER_USERNAME);
    return {
      namespace: this.namespace,
      persistentVolumeClaims: base.persistentVolumeClaims,
      growPersistentVolumeClaim: base.growPersistentVolumeClaim,
      pods: base.pods,
      networkPolicies: { get: policies.get, create: policies.create, list: policies.list, delete: policies.delete },
      exec: async (pod, execOptions) => this.exec(pod, execOptions),
      listVolumeAttachments: base.listVolumeAttachments,
      getNode: async () => null,
      runtimeClassExists: async (name) => {
        this.calls.push({ op: 'getClusterClass', name });
        this.fault('getClusterClass');
        return this.runtimeClasses.has(name);
      },
      storageClassExists: async (name) => {
        this.calls.push({ op: 'getClusterClass', name });
        this.fault('getClusterClass');
        return this.storageClasses.has(name);
      },
      listEvents: base.listEvents,
    };
  }

  /**
   * The scheduler places a Pod it had left unplaced (`scheduler`): on `podNode`, in `podPhase`, its `PodScheduled`
   * condition `True`, and its volume attached there.
   */
  place(name: string): void {
    this.mutate<Pod>('pods', name, (pod) => {
      pod.spec.nodeName = this.podNode;
      const conditions = (pod.status?.conditions ?? []).filter((c) => c.type !== 'PodScheduled');
      pod.status = { ...pod.status, phase: this.podPhase, conditions: [...conditions, { type: 'PodScheduled', status: 'True', lastTransitionTime: new Date().toISOString() }] };
      this.attach(pod);
    });
  }

  /**
   * The kubelet leaves a placed Pod's containers waiting with `reason` and `message`: its init containers when `init`,
   * else its containers, e.g. `ContainerCreating` while a volume will not attach, or `ErrImagePull`.
   */
  holdContainers(name: string, waiting: { reason: string; message?: string; init?: boolean }): void {
    this.mutate<Pod>('pods', name, (pod) => {
      const list = waiting.init ? 'initContainers' : 'containers';
      const statuses = (Array.isArray(pod.spec[list]) ? (pod.spec[list] as Array<{ name: string }>) : []).map((c) => ({
        name: c.name,
        state: { waiting: { reason: waiting.reason, ...(waiting.message !== undefined ? { message: waiting.message } : {}) } },
      }));
      pod.status = { ...pod.status, phase: 'Pending', [waiting.init ? 'initContainerStatuses' : 'containerStatuses']: statuses };
    });
  }

  /**
   * An event about the stored Pod `podName`, as the scheduler, the kubelet or the attach/detach controller records it:
   * `type` Normal or Warning, at `at`. `host` is the reporting node, `series` the time a repeated event was last seen.
   */
  addEvent(podName: string, event: { type: 'Normal' | 'Warning'; reason: string; message: string; at: Date; host?: string; series?: Date; eventTime?: boolean }): KubeEvent {
    const pod = this.stores.pods.get(podName) as Pod | undefined;
    if (!pod) throw new Error(`no pod ${podName}`);
    const made: KubeEvent = {
      apiVersion: 'v1',
      kind: 'Event',
      metadata: { name: `${podName}.${randomUUID().slice(0, 8)}`, namespace: this.namespace, uid: randomUUID() },
      involvedObject: { kind: 'Pod', name: podName, uid: pod.metadata.uid },
      type: event.type,
      reason: event.reason,
      message: event.message,
      ...(event.host ? { source: { component: 'kubelet', host: event.host } } : {}),
      ...(event.eventTime ? { eventTime: event.at.toISOString() } : { firstTimestamp: event.at.toISOString(), lastTimestamp: event.at.toISOString() }),
      ...(event.series ? { series: { count: 2, lastObservedTime: event.series.toISOString() } } : {}),
    };
    this.events.push(made);
    return clone(made);
  }

  private exec(name: string, options: KubeExecOptions): KubeExec {
    this.calls.push({ op: 'exec', kind: 'pods', name });
    this.fault('exec', 'pods');
    const pod = this.stores.pods.get(name) as Pod | undefined;
    if (!pod) throw new KubeApiError(404, 'NotFound', `pods "${name}" not found`);
    if (pod.status?.phase !== 'Running') throw new KubeApiError(400, 'BadRequest', `cannot exec into a container in pod ${name}, which is not running`);
    let resolve!: (status: { exitCode: number }) => void;
    let reject!: (error: Error) => void;
    const done = new Promise<{ exitCode: number }>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    done.catch(() => undefined);
    const exec: FakeExec = {
      pod: name,
      command: [...options.command],
      tty: options.tty === true,
      stdin: [],
      stdinClosed: false,
      resizes: [],
      closed: false,
      stdout: (data) => options.onStdout?.(Buffer.from(data)),
      stderr: (data) => options.onStderr?.(Buffer.from(data)),
      exit: (exitCode) => resolve({ exitCode }),
      lose: () => reject(new KubeAmbiguousError(`EXEC pods ${name}: the stream ended with no status`)),
    };
    this.execs.push(exec);
    // After the caller has the stream in hand, as a real command's first output comes after the upgrade.
    setImmediate(() => this.onExec?.(exec));
    return {
      write: async (data) => {
        if (exec.closed) throw new KubeAmbiguousError(`EXEC pods ${name}: the stream is closed`);
        exec.stdin.push(Buffer.from(data));
      },
      closeStdin: () => {
        exec.stdinClosed = true;
      },
      resize: (columns, rows) => {
        exec.resizes.push({ columns, rows });
      },
      pause: () => undefined,
      resume: () => undefined,
      close: () => {
        exec.closed = true;
        exec.lose();
      },
      done,
    };
  }

  /**
   * A Pod created through the API server by someone other than the manager — a tenant, an
   * operator, a controller — through the same admission and name uniqueness the manager meets.
   */
  async submitPod(pod: Pod, options: { username: string; dryRun?: boolean }): Promise<Pod> {
    return this.resource<Pod>('pods', async () => undefined, options.username).create(pod, { dryRun: options.dryRun });
  }

  /** An update of a stored Pod through the API server, admission included (`subResource` as sent). */
  async updatePod(name: string, change: (pod: Pod) => void, options: { username: string; subResource?: string }): Promise<Pod> {
    const before = this.stores.pods.get(name) as Pod | undefined;
    if (!before) throw new KubeApiError(404, 'NotFound', `pods "${name}" not found`);
    const after = clone(before);
    change(after);
    await this.admit('UPDATE', after, before, options.username, false, options.subResource);
    after.metadata.resourceVersion = String(this.version++);
    this.stores.pods.set(name, after);
    this.emit('pods', 'MODIFIED', after);
    return clone(after);
  }

  /** The kubelet reports every container of a stored Pod stopped: a terminal phase it vouches for (`reason` the runner's, e.g. OOMKilled). */
  stopPod(name: string, exitCode = 0, reason = exitCode ? 'Error' : 'Completed', finishedAt?: Date, message?: string): void {
    this.mutate<Pod>('pods', name, (pod) => {
      reportStopped(pod, exitCode, reason, finishedAt);
      if (message) pod.status!.containerStatuses![0].state!.terminated!.message = message;
    });
    this.settleDeletion(name);
  }

  /**
   * The kubelet evicts a stored Pod: its containers killed (137) and the Pod Failed with reason Evicted and the
   * kubelet's sentence, e.g. "Usage of EmptyDir volume \"tmp\" exceeds the limit \"1Gi\"." for a full /tmp.
   */
  evictPod(name: string, message: string): void {
    this.mutate<Pod>('pods', name, (pod) => {
      reportStopped(pod, 137, 'Error');
      pod.status = { ...pod.status, phase: 'Failed', reason: 'Evicted', message };
    });
    this.settleDeletion(name);
  }

  /**
   * A deletion through the API server, as an operator's `kubectl delete pod`, an eviction or a drain
   * sends it: a Pod with a finalizer stays, deletion stamped, and its kubelet reports it stopped (unless
   * `kubeletReportsDeletions` is off); one without goes at once.
   */
  async deletePod(name: string, options: { uid?: string; username?: string } = {}): Promise<void> {
    await this.pods(async () => undefined, options.username ?? 'operator').delete(name, { uid: options.uid });
  }

  /** PodGC marks a Pod of an unreachable or out-of-service node Failed: the API's word, not the kubelet's. */
  markFailedByControlPlane(name: string): void {
    this.mutate<Pod>('pods', name, (pod) => {
      pod.status = {
        ...pod.status,
        phase: 'Failed',
        conditions: [...(pod.status?.conditions ?? []), { type: 'DisruptionTarget', status: 'True', reason: 'DeletionByPodGC' }],
      };
    });
  }

  /** The volume's attachment is gone, as the attach/detach controller would remove it. */
  detach(pvName: string): void {
    for (const [name, va] of this.volumeAttachments) if (va.spec.source.persistentVolumeName === pvName) this.volumeAttachments.delete(name);
  }

  inject(fault: FakeKubeFault): void {
    this.faults.push({ times: 1, ...fault });
  }

  clearFaults(): void {
    this.faults = [];
  }

  /**
   * Holds every create of `kind` before the API server reads it, until the test lets it through by name: two callers'
   * creates are then answered in the order the test chooses, whatever each did before its call. `holding(n)` resolves
   * once n are held, `let(name)` lets that one through, and `free()` ends the hold and lets every held one through.
   */
  holdCreates(kind: Kind): { holding: (count: number) => Promise<void>; let: (name: string) => void; free: () => void } {
    const held: HeldCreates = { kind, waiting: new Map(), watchers: [] };
    this.held = held;
    return {
      holding: (count) => new Promise<void>((reached) => {
        held.watchers.push({ count, reached });
        this.heldNow(held);
      }),
      let: (name) => {
        const go = held.waiting.get(name);
        if (!go) throw new Error(`no create of ${name} is held`);
        held.waiting.delete(name);
        go();
      },
      free: () => {
        if (this.held === held) this.held = undefined;
        for (const go of held.waiting.values()) go();
        held.waiting.clear();
      },
    };
  }

  private heldNow(held: HeldCreates): void {
    for (const watcher of held.watchers.filter((w) => held.waiting.size >= w.count)) {
      held.watchers.splice(held.watchers.indexOf(watcher), 1);
      watcher.reached();
    }
  }

  count(op: FakeKubeOp, kind?: Kind): number {
    return this.calls.filter((call) => call.op === op && (kind === undefined || call.kind === kind)).length;
  }

  /** Every object of `kind`, as stored. */
  all<T extends KubeObject>(kind: Kind): T[] {
    return [...this.stores[kind].values()].map((object) => clone(object) as T);
  }

  object<T extends KubeObject>(kind: Kind, name: string): T | undefined {
    const found = this.stores[kind].get(name);
    return found ? (clone(found) as T) : undefined;
  }

  /** Put an object in place as an operator or another tool would — not through the manager. */
  plant<T extends KubeObject>(kind: Kind, object: T): T {
    return this.store(kind, clone(object));
  }

  /** Change a stored object in place (phase, annotations…) as the cluster would. */
  mutate<T extends KubeObject>(kind: Kind, name: string, change: (object: T) => void): void {
    const found = this.stores[kind].get(name) as T | undefined;
    if (!found) throw new Error(`no ${kind} ${name}`);
    change(found);
    found.metadata.resourceVersion = String(this.version++);
    this.emit(kind, 'MODIFIED', found);
  }

  /** Remove an object as an operator would, whatever its UID and finalizers (a force delete of a Pod whose finalizer was taken off). */
  remove(kind: Kind, name: string): void {
    const found = this.stores[kind].get(name);
    if (!found) return;
    this.stores[kind].delete(name);
    if (kind === 'pods') this.detachUnused();
    this.emit(kind, 'DELETED', found);
  }

  /**
   * The PV a deleted claim was bound to is Released, its claimRef kept, and one whose reclaim policy was changed to Delete
   * is deleted with its image, unless the provisioner is held (`provisionerHeld`): it is then Released until `reclaim`.
   */
  private release(claim: PersistentVolumeClaim): void {
    for (const pv of this.persistentVolumes.values()) {
      if (pv.spec.claimRef?.uid !== claim.metadata.uid) continue;
      pv.status = { phase: 'Released' };
      pv.metadata.resourceVersion = String(this.version++);
    }
    if (!this.provisionerHeld) this.reclaim();
  }

  /** While set, the CSI provisioner does not act on a Released PV with the policy Delete. */
  provisionerHeld = false;

  reclaim(): void {
    for (const [name, pv] of this.persistentVolumes) {
      if (pv.status?.phase === 'Released' && pv.spec.persistentVolumeReclaimPolicy === 'Delete') this.persistentVolumes.delete(name);
    }
  }

  /**
   * The CSI resizer's work on the claim `name`: its PV made as large as it asks, and the claim's `status.capacity` with
   * it (the filesystem's growth, the kubelet's at the next mount, is not played).
   */
  resize(name: string): void {
    const claim = this.stores.persistentvolumeclaims.get(name) as PersistentVolumeClaim | undefined;
    const storage = claim?.spec.resources?.requests?.storage;
    if (!claim || !storage) return;
    const pv = claim.spec.volumeName ? this.persistentVolumes.get(claim.spec.volumeName) : undefined;
    if (pv) {
      pv.spec.capacity = { ...pv.spec.capacity, storage };
      pv.metadata.resourceVersion = String(this.version++);
    }
    claim.status = { ...claim.status, capacity: { storage } };
    claim.metadata.resourceVersion = String(this.version++);
  }

  /** Bind a pending claim to a fresh PV with a CSI volume handle. */
  bind(name: string): PersistentVolume {
    const pvc = this.stores.persistentvolumeclaims.get(name) as PersistentVolumeClaim | undefined;
    if (!pvc) throw new Error(`no claim ${name}`);
    const pvName = `pvc-${pvc.metadata.uid}`;
    const pv: PersistentVolume = {
      apiVersion: 'v1',
      kind: 'PersistentVolume',
      // Made for the claim, so never before it: the API server stamps both.
      metadata: { name: pvName, uid: randomUUID(), resourceVersion: String(this.version++), creationTimestamp: new Date().toISOString() },
      spec: {
        storageClassName: pvc.spec.storageClassName,
        claimRef: { namespace: this.namespace, name, uid: pvc.metadata.uid },
        // Ceph-CSI names the pool and the RBD image in the volume's attributes.
        csi: (() => {
          const image = randomUUID();
          return {
            driver: 'rbd.csi.ceph.com',
            volumeHandle: `0001-0009-test-0000000000000001-${image}`,
            volumeAttributes: { clusterID: 'test', pool: 'orbit-test', imageName: `csi-vol-${image}` },
          };
        })(),
        persistentVolumeReclaimPolicy: 'Retain',
        ...(pvc.spec.resources?.requests?.storage ? { capacity: { storage: pvc.spec.resources.requests.storage } } : {}),
      },
      status: { phase: 'Bound' },
    };
    this.persistentVolumes.set(pvName, pv);
    pvc.spec.volumeName = pvName;
    pvc.status = { phase: 'Bound' };
    return clone(pv);
  }

  /**
   * The PV controller's bind of a claim that names `pv` (`spec.volumeName`): when the PV is free, or reserved for that
   * claim by name and namespace with no other UID. A claim that names a PV held by another stays Pending.
   */
  private bindReserved(pv: PersistentVolume): void {
    for (const object of this.stores.persistentvolumeclaims.values()) {
      const claim = object as PersistentVolumeClaim;
      if (claim.spec.volumeName !== pv.metadata.name || claim.status?.phase === 'Bound') continue;
      const ref = pv.spec.claimRef;
      const free = !ref || (ref.name === claim.metadata.name && ref.namespace === claim.metadata.namespace && (!ref.uid || ref.uid === claim.metadata.uid));
      if (!free || claim.spec.storageClassName !== pv.spec.storageClassName) continue;
      pv.spec.claimRef = { ...(ref ?? {}), kind: 'PersistentVolumeClaim', apiVersion: 'v1', namespace: claim.metadata.namespace, name: claim.metadata.name, uid: claim.metadata.uid };
      pv.status = { phase: 'Bound' };
      pv.metadata.resourceVersion = String(this.version++);
      claim.status = { phase: 'Bound' };
      claim.metadata.resourceVersion = String(this.version++);
      this.emit('persistentvolumeclaims', 'MODIFIED', claim);
    }
  }

  /** The guard's second configuration's answer for the manager's request, as the API server applies it. */
  private async admitVolume(
    request: { resource: 'persistentvolumeclaims' | 'persistentvolumes'; operation: 'DELETE' | 'UPDATE'; name: string; object: PersistentVolume | null; oldObject: PersistentVolume | PersistentVolumeClaim },
    username: string,
  ): Promise<void> {
    if (!this.volumeAdmission || username !== this.volumeAdmissionUsername) return;
    let answer: { allowed: boolean; message?: string };
    try {
      answer = await this.volumeAdmission({
        uid: randomUUID(),
        resource: { group: '', version: 'v1', resource: request.resource },
        operation: request.operation,
        ...(request.resource === 'persistentvolumeclaims' ? { namespace: this.namespace } : {}),
        name: request.name,
        userInfo: { username },
        object: request.object,
        oldObject: request.oldObject,
      });
    } catch (error) {
      throw new KubeApiError(500, 'InternalError', `Internal error occurred: failed calling webhook "${FAKE_ADMISSION_WEBHOOK_NAME}": ${(error as Error).message}`);
    }
    if (!answer.allowed) {
      throw new KubeApiError(403, 'Forbidden', `admission webhook "${FAKE_ADMISSION_WEBHOOK_NAME}" denied the request: ${answer.message ?? 'without explanation'}`);
    }
  }

  private fault(op: FakeKubeOp, kind?: Kind): FakeKubeFault | undefined {
    const index = this.faults.findIndex((f) => f.op === op && (f.kind === undefined || f.kind === kind));
    if (index < 0) return undefined;
    const fault = this.faults[index];
    fault.times = (fault.times ?? 1) - 1;
    if (fault.times <= 0) this.faults.splice(index, 1);
    if (fault.mode === 'status') throw new KubeApiError(fault.status ?? 500, 'InternalError', `injected ${fault.status ?? 500}`);
    if (fault.mode === 'unreachable') throw new KubeUnreachableError(`injected: ${op} never reached the API server`);
    // Only a create can commit before its answer is lost; any other call simply has no answer.
    if (op !== 'create') throw new KubeAmbiguousError(`injected timeout of ${op}`);
    return fault;
  }

  /** The ResourceQuota's admission of one more object of `kind`, in the words the API server refuses with. */
  private enforceQuota(kind: Kind, object: KubeObject, update = false): void {
    const quota = this.resourceQuota;
    if (!quota || kind === 'configmaps' || kind === 'daemonrecords' || kind === 'drivesecrets' || kind === 'networkpolicies') return;
    const name = object.metadata.name;
    // An update is counted in place of the object it replaces, as one more object it is not.
    const counted = [...this.stores[kind].values()].filter((stored) => {
      if (update && stored.metadata.name === name) return false;
      const phase = kind === 'pods' ? (stored as unknown as Pod).status?.phase : undefined;
      return phase !== 'Succeeded' && phase !== 'Failed';
    });
    const refuse = (what: string, requested: string | number, used: string | number, limited: string | number): never => {
      throw new KubeApiError(
        403,
        'Forbidden',
        `${kind} "${name}" is forbidden: exceeded quota: ${quota.name}, requested: ${what}=${requested}, used: ${what}=${used}, limited: ${what}=${limited}`,
      );
    };
    const hard = quota.hard[kind];
    if (hard !== undefined && !update && counted.length + 1 > hard) refuse(kind, 1, counted.length, hard);
    for (const size of QUOTA_SIZES[kind] ?? []) {
      const limit = quota.hard[size];
      if (limit === undefined) continue;
      const used = counted.reduce((sum, stored) => sum + quotaSizeOf(size, stored), 0);
      const requested = quotaSizeOf(size, object);
      if (used + requested > quotaUnits(size, limit)) refuse(size, requested, used, quotaUnits(size, limit));
    }
  }

  private store<T extends KubeObject>(kind: Kind, object: T): T {
    object.metadata.uid ??= randomUUID();
    if (kind === 'drivesecrets' && object.metadata.namespace !== undefined && object.metadata.namespace !== this.filesNamespace) {
      throw new KubeApiError(400, 'BadRequest', 'the namespace of the provided object does not match the namespace sent on the request');
    }
    object.metadata.namespace ??= kind === 'drivesecrets' ? this.filesNamespace : kind === 'daemonrecords' ? BLK_NAMESPACE : this.namespace;
    object.metadata.resourceVersion = String(this.version++);
    object.metadata.creationTimestamp ??= new Date().toISOString();
    if (kind === 'pods') {
      const pod = object as unknown as Pod;
      if (this.scheduler && (!this.scheduler.pods || this.scheduler.pods(pod.metadata.name)) && !pod.spec.nodeName && !pod.status) {
        // No node has room: Pending, unplaced, and nothing attached (§16.11).
        const since = this.scheduler.since().toISOString();
        object.metadata.creationTimestamp = since;
        pod.status = {
          phase: 'Pending',
          conditions: [{ type: 'PodScheduled', status: 'False', reason: this.scheduler.reason, message: this.scheduler.message, lastTransitionTime: since }],
        };
      } else {
        pod.spec.nodeName ??= this.podNode;
        pod.status ??= { phase: this.podPhase };
        this.attach(pod);
      }
    }
    if (kind === 'persistentvolumeclaims') {
      (object as unknown as PersistentVolumeClaim).status ??= { phase: 'Pending' };
    }
    this.stores[kind].set(object.metadata.name, object);
    if (kind === 'persistentvolumeclaims' && this.autoBind && !(object as unknown as PersistentVolumeClaim).spec.volumeName) {
      this.bind(object.metadata.name);
    }
    if (kind === 'persistentvolumeclaims' && (object as unknown as PersistentVolumeClaim).spec.volumeName) {
      const pv = this.persistentVolumes.get((object as unknown as PersistentVolumeClaim).spec.volumeName!);
      if (pv) this.bindReserved(pv);
    }
    this.emit(kind, 'ADDED', object);
    return clone(object);
  }

  /** The attach/detach controller: each bound volume a scheduled Pod uses is attached to its node. */
  private attach(pod: Pod): void {
    for (const volume of pod.spec.volumes ?? []) {
      const claim = volume.persistentVolumeClaim && (this.stores.persistentvolumeclaims.get(volume.persistentVolumeClaim.claimName) as PersistentVolumeClaim | undefined);
      const pvName = claim?.spec.volumeName;
      if (!pvName || !pod.spec.nodeName) continue;
      const name = `csi-${pvName}-${pod.spec.nodeName}`;
      if (this.volumeAttachments.has(name)) continue;
      this.volumeAttachments.set(name, {
        apiVersion: 'storage.k8s.io/v1',
        kind: 'VolumeAttachment',
        metadata: { name, uid: randomUUID(), resourceVersion: String(this.version++) },
        spec: { attacher: 'rbd.csi.ceph.com', nodeName: pod.spec.nodeName, source: { persistentVolumeName: pvName } },
        status: { attached: true },
      });
    }
    if (this.blkPlugin && pod.spec.nodeName && isManagedVmPod(pod)) this.plant<ConfigMap>('daemonrecords', this.daemonRecord(pod));
  }

  /** The record the node plugin keeps of the daemon it started for a placed VM-shaped Pod (`src/blk-csi/record.go`). */
  daemonRecord(pod: Pod): ConfigMap {
    const { runner, generation, pvcUid, claim } = (pod.spec.volumes!.find((v) => v.name === 'blk')!.csi as { volumeAttributes: Record<string, string> }).volumeAttributes;
    const pv = this.persistentVolumes.get((this.stores.persistentvolumeclaims.get(claim) as PersistentVolumeClaim).spec.volumeName!)!;
    const { pool, imageName, radosNamespace } = pv.spec.csi!.volumeAttributes!;
    const nonce = String(1_000_000_000 + this.version);
    const start = {
      runner,
      generation: Number(generation),
      pod: { name: pod.metadata.name, uid: pod.metadata.uid },
      node: { name: pod.spec.nodeName, uid: `${pod.spec.nodeName}-uid` },
      pvcUid,
      volumeHandle: pv.spec.csi!.volumeHandle,
      image: { pool, namespace: radosNamespace ?? '', name: imageName },
      daemon: {
        unit: `orbit-blk-${runner}.service`,
        invocationId: randomUUID().replaceAll('-', ''),
        pid: 4242,
        startedAt: new Date().toISOString(),
        watcher: { address: `192.0.2.10:0/${nonce}`, nonce },
      },
    };
    return {
      apiVersion: 'v1',
      kind: 'ConfigMap',
      metadata: { name: storageDaemonRecordName(runner, start.generation) },
      data: { 'daemon.json': JSON.stringify({ version: 1, start, stop: null }) },
    };
  }

  /** The node plugin's STOPPED judgement of every daemon whose Pod is gone. */
  private stopDaemons(): void {
    if (!this.blkPlugin) return;
    const live = new Set([...this.stores.pods.values()].map((pod) => pod.metadata.uid));
    for (const object of this.stores.daemonrecords.values()) {
      const { data } = object as ConfigMap;
      const record = JSON.parse(data!['daemon.json']);
      if (record.stop || live.has(record.start.pod.uid)) continue;
      record.stop = { verdict: 'STOPPED', judgedAt: new Date().toISOString(), daemon: record.start.daemon, checks: ['unit', 'pid', 'process', 'watcher'] };
      data!['daemon.json'] = JSON.stringify(record);
    }
  }

  /** …and detaches a volume once no stored Pod uses it, unless the test holds it attached. */
  private detachUnused(): void {
    this.stopDaemons();
    if (!this.autoDetach) return;
    const used = new Set<string>();
    for (const object of this.stores.pods.values()) {
      for (const volume of (object as Pod).spec.volumes ?? []) {
        const claim = volume.persistentVolumeClaim && (this.stores.persistentvolumeclaims.get(volume.persistentVolumeClaim.claimName) as PersistentVolumeClaim | undefined);
        if (claim?.spec.volumeName) used.add(claim.spec.volumeName);
      }
    }
    for (const [name, va] of this.volumeAttachments) {
      if (!used.has(va.spec.source.persistentVolumeName ?? '')) this.volumeAttachments.delete(name);
    }
  }

  /** A Pod being deleted goes once no finalizer holds it and its kubelet is done with it (it has ended). */
  private settleDeletion(name: string): void {
    const pod = this.stores.pods.get(name) as Pod | undefined;
    if (!pod?.metadata.deletionTimestamp || (pod.metadata.finalizers ?? []).length > 0 || !podTerminated(pod)) return;
    this.stores.pods.delete(name);
    this.detachUnused();
    this.emit('pods', 'DELETED', pod);
  }

  /** The Pods of the namespace: a resource like the others, finalizers kept on delete, and a JSON Patch. */
  private pods(pause: () => Promise<void>, username: string): KubePods {
    const objects = this.stores.pods;
    const base = this.resource<Pod>('pods', pause, username);
    return {
      ...base,
      delete: async (name, options) => {
        const found = objects.get(name) as Pod | undefined;
        if (!found || (found.metadata.finalizers ?? []).length === 0) return base.delete(name, options);
        await pause();
        const grace = options?.gracePeriodSeconds;
        this.calls.push({ op: 'delete', kind: 'pods', name, ...(grace !== undefined ? { gracePeriodSeconds: grace } : {}) });
        this.fault('delete', 'pods');
        if (options?.uid && found.metadata.uid !== options.uid) {
          throw new KubeApiError(409, 'Conflict', `Precondition failed: UID in precondition: ${options.uid}, UID in object meta: ${found.metadata.uid}`);
        }
        // Held by its finalizers: the deletion is stamped, the kubelet stops it, and it stays.
        found.metadata.deletionTimestamp ??= new Date().toISOString();
        if (this.kubeletReportsDeletions && !podTerminated(found)) reportStopped(found, 0, 'Completed');
        found.metadata.resourceVersion = String(this.version++);
        this.emit('pods', 'MODIFIED', found);
        this.settleDeletion(name);
      },
      patch: async (name, operations) => {
        await pause();
        this.calls.push({ op: 'patch', kind: 'pods', name });
        this.fault('patch', 'pods');
        const before = objects.get(name) as Pod | undefined;
        if (!before) throw new KubeApiError(404, 'NotFound', `pods "${name}" not found`);
        const after = applyJsonPatch(before, operations);
        await this.admit('UPDATE', after, before, username, false);
        after.metadata.resourceVersion = String(this.version++);
        objects.set(name, after);
        this.emit('pods', 'MODIFIED', after);
        this.settleDeletion(name);
        return clone(after);
      },
    };
  }

  /** The installed webhook's answer, as the API server applies it with `failurePolicy: Fail`. */
  private async admit(operation: 'CREATE' | 'UPDATE', object: Pod, oldObject: Pod | null, username: string, dryRun: boolean, subResource?: string): Promise<void> {
    if (!this.admission) return;
    let answer: { allowed: boolean; message?: string };
    try {
      answer = await this.admission({
        uid: randomUUID(),
        resource: { group: '', version: 'v1', resource: 'pods' },
        ...(subResource ? { subResource } : {}),
        operation,
        namespace: this.namespace,
        name: object.metadata.name,
        userInfo: { username },
        object: clone(object),
        oldObject: oldObject ? clone(oldObject) : null,
        dryRun,
      });
    } catch (error) {
      throw new KubeApiError(500, 'InternalError', `Internal error occurred: failed calling webhook "${FAKE_ADMISSION_WEBHOOK_NAME}": ${(error as Error).message}`);
    }
    if (!answer.allowed) {
      throw new KubeApiError(403, 'Forbidden', `admission webhook "${FAKE_ADMISSION_WEBHOOK_NAME}" denied the request: ${answer.message ?? 'without explanation'}`);
    }
  }

  private async admitPolicy(operation: 'CREATE' | 'DELETE', name: string, object: NetworkPolicy | null, oldObject: NetworkPolicy | null, username: string): Promise<void> {
    if (!this.policyAdmission) return;
    let answer: { allowed: boolean; message?: string };
    try {
      answer = await this.policyAdmission({
        uid: randomUUID(),
        kind: { group: 'networking.k8s.io', version: 'v1', kind: 'NetworkPolicy' },
        resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
        operation,
        namespace: this.namespace,
        name,
        userInfo: { username },
        object,
        oldObject,
      });
    } catch (error) {
      throw new KubeApiError(500, 'InternalError', `Internal error occurred: failed calling webhook "${FAKE_ADMISSION_WEBHOOK_NAME}": ${(error as Error).message}`);
    }
    if (!answer.allowed) {
      throw new KubeApiError(403, 'Forbidden', `admission webhook "${FAKE_ADMISSION_WEBHOOK_NAME}" denied the request: ${answer.message ?? 'without explanation'}`);
    }
  }

  private emit(kind: Kind, type: KubeWatchEvent<KubeObject>['type'], object: KubeObject): void {
    for (const watcher of this.watchers) {
      if (watcher.kind === kind && selects(watcher.selector, object)) watcher.onEvent({ type, object: clone(object) });
    }
  }

  private resource<T extends KubeObject>(kind: Kind, pause: () => Promise<void>, username: string): KubeResource<T> {
    const objects = this.stores[kind];
    return {
      get: async (name) => {
        await pause();
        this.calls.push({ op: 'get', kind, name });
        this.fault('get', kind);
        const found = objects.get(name);
        return found ? (clone(found) as T) : null;
      },
      create: async (object, options) => {
        await pause();
        if (options?.dryRun) {
          // Admission runs and answers; nothing is stored, and no fault meant for a create applies.
          this.calls.push({ op: 'dryRunCreate', kind, name: object.metadata.name });
          if (kind === 'pods') await this.admit('CREATE', clone(object) as unknown as Pod, null, username, true);
          this.enforceQuota(kind, object);
          return clone(object);
        }
        const held = this.held;
        if (held?.kind === kind) {
          await new Promise<void>((go) => {
            held.waiting.set(object.metadata.name, go);
            this.heldNow(held);
          });
        }
        this.calls.push({ op: 'create', kind, name: object.metadata.name });
        const fault = this.fault('create', kind);
        if (fault?.mode === 'timeout') throw new KubeAmbiguousError(`injected timeout before ${kind} ${object.metadata.name} committed`);
        if (kind === 'pods') await this.admit('CREATE', clone(object) as unknown as Pod, null, username, false);
        if (kind === 'networkpolicies') await this.admitPolicy('CREATE', object.metadata.name, clone(object) as unknown as NetworkPolicy, null, username);
        this.enforceQuota(kind, object);
        if (objects.has(object.metadata.name)) {
          throw new KubeApiError(409, 'AlreadyExists', `${kind} "${object.metadata.name}" already exists`);
        }
        const stored = this.store(kind, clone(object));
        if (fault?.mode === 'commit-then-timeout') throw new KubeAmbiguousError(`injected timeout after ${kind} ${object.metadata.name} committed`);
        return stored as T;
      },
      delete: async (name, options) => {
        await pause();
        const grace = options?.gracePeriodSeconds;
        this.calls.push({ op: 'delete', kind, name, ...(grace !== undefined ? { gracePeriodSeconds: grace } : {}) });
        this.fault('delete', kind);
        const found = objects.get(name);
        if (!found) return;
        if (options?.uid && found.metadata.uid !== options.uid) {
          throw new KubeApiError(409, 'Conflict', `Precondition failed: UID in precondition: ${options.uid}, UID in object meta: ${found.metadata.uid}`);
        }
        if (kind === 'networkpolicies') await this.admitPolicy('DELETE', name, null, clone(found) as unknown as NetworkPolicy, username);
        if (kind === 'persistentvolumeclaims') {
          await this.admitVolume({ resource: 'persistentvolumeclaims', operation: 'DELETE', name, object: null, oldObject: clone(found) as unknown as PersistentVolumeClaim }, username);
        }
        if (options?.dryRun) return;
        objects.delete(name);
        if (kind === 'pods') this.detachUnused();
        if (kind === 'persistentvolumeclaims') this.release(found as unknown as PersistentVolumeClaim);
        this.emit(kind, 'DELETED', found);
      },
      list: async (options) => {
        await pause();
        this.calls.push({ op: 'list', kind });
        this.fault('list', kind);
        return [...objects.values()].filter((o) => selects(options?.labelSelector, o)).map((o) => clone(o) as T);
      },
      watch: (options, onEvent) => {
        this.calls.push({ op: 'watch', kind });
        const watcher = { kind, selector: options.labelSelector, onEvent: onEvent as (event: KubeWatchEvent<KubeObject>) => void };
        this.watchers.push(watcher);
        let stop: () => void = () => undefined;
        const done = new Promise<void>((resolve) => {
          stop = () => {
            const at = this.watchers.indexOf(watcher);
            if (at >= 0) this.watchers.splice(at, 1);
            resolve();
          };
        });
        return { stop: () => stop(), done };
      },
    };
  }
}

/** The kubelet's report of every container of `pod` stopped (`reason` the runner's, e.g. OOMKilled). */
function reportStopped(pod: Pod, exitCode: number, reason: string, at = new Date()): void {
  const finishedAt = at.toISOString();
  const statuses = (key: 'initContainers' | 'containers') =>
    (Array.isArray(pod.spec[key]) ? (pod.spec[key] as Array<{ name: string }>) : []).map((c) => ({
      name: c.name,
      state: { terminated: key === 'initContainers' ? { exitCode: 0, reason: 'Completed', finishedAt } : { exitCode, reason, finishedAt } },
    }));
  // A stop is no eviction: an earlier one's reason and sentence (evictPod) are not carried over.
  const { reason: _reason, message: _message, ...status } = pod.status ?? {};
  pod.status = {
    ...status,
    phase: exitCode ? 'Failed' : 'Succeeded',
    initContainerStatuses: statuses('initContainers'),
    containerStatuses: statuses('containers'),
  };
}

/**
 * `operations` applied to a copy of `pod`, all or none, as the API server applies a JSON Patch: the
 * paths a managed Pod's patch uses (`/metadata/uid`, `/metadata/finalizers/<i>`). A `test` that does
 * not hold, or a path it cannot follow, is the API server's 422.
 */
function applyJsonPatch(pod: Pod, operations: JsonPatchOperation[]): Pod {
  const after = clone(pod);
  const invalid = (why: string) => new KubeApiError(422, 'Invalid', `the server rejected our request due to an error in our request: ${why}`);
  for (const { op, path, value } of operations) {
    const finalizer = /^\/metadata\/finalizers\/(\d+)$/.exec(path);
    if (path === '/metadata/uid' && op === 'test') {
      if (after.metadata.uid !== value) throw invalid(`testing value ${path} failed`);
    } else if (finalizer) {
      const at = Number(finalizer[1]);
      const list = after.metadata.finalizers ?? [];
      if (at >= list.length) throw invalid(`${path}: no such element`);
      if (op === 'test' && list[at] !== value) throw invalid(`testing value ${path} failed`);
      if (op === 'remove') after.metadata.finalizers = list.filter((_, i) => i !== at);
    } else {
      throw invalid(`${op} ${path} is not a patch this fake applies`);
    }
  }
  return after;
}

/**
 * `operations` applied to a copy of `pv`, all or none: the paths a pool PV's reservation and a closed account's delete
 * use (`test` of `/metadata/uid` and `/spec/claimRef/uid`, `replace` of `/spec/claimRef` and of the reclaim policy).
 * Anything else is the API server's 422.
 */
function applyPvPatch(pv: PersistentVolume, operations: JsonPatchOperation[]): PersistentVolume {
  const after = clone(pv);
  const invalid = (why: string) => new KubeApiError(422, 'Invalid', `the server rejected our request due to an error in our request: ${why}`);
  for (const { op, path, value } of operations) {
    if (op === 'test' && path === '/metadata/uid') {
      if (after.metadata.uid !== value) throw invalid(`testing value ${path} failed`);
    } else if (op === 'test' && path === '/spec/claimRef/uid') {
      if (after.spec.claimRef?.uid !== value) throw invalid(`testing value ${path} failed`);
    } else if (op === 'replace' && path === '/spec/claimRef') {
      if (!after.spec.claimRef) throw invalid(`${path}: no such element`);
      after.spec.claimRef = clone(value as NonNullable<PersistentVolume['spec']['claimRef']>);
    } else if (op === 'replace' && path === '/spec/persistentVolumeReclaimPolicy') {
      after.spec.persistentVolumeReclaimPolicy = value as string;
    } else {
      throw invalid(`${op} ${path} is not a patch this fake applies`);
    }
  }
  return after;
}

/** `a=b,c=d` equality selectors, which is all the managed runner manager would ever use. */
function selects(selector: string | undefined, object: KubeObject): boolean {
  if (!selector) return true;
  const labels = object.metadata.labels ?? {};
  return selector.split(',').every((term) => {
    const [key, value] = term.split('=');
    return labels[key.trim()] === value?.trim();
  });
}

/**
 * The Kubernetes client constructor for a test where it must never be reached: a construction is
 * recorded, and what it hands back records every resource method too (and throws), so a client
 * built by mistake is caught at its constructor and at each call.
 */
export function tripwireKubeClientFactory(record: string[]): () => ManagedKubeClient {
  return () => {
    record.push('kube client constructed');
    return tripwireKubeClient(record);
  };
}

/** A client whose every resource method records and throws: for proving nothing reaches one. */
export function tripwireKubeClient(record: string[]): ManagedKubeClient {
  const trap = (what: string) => () => {
    record.push(what);
    throw new Error(`tripwire: ${what}`);
  };
  const resource = (kind: string): KubeResource<never> => ({
    get: trap(`${kind}.get`),
    create: trap(`${kind}.create`),
    delete: trap(`${kind}.delete`),
    list: trap(`${kind}.list`),
    watch: trap(`${kind}.watch`),
  });
  return {
    namespace: 'tripwire',
    persistentVolumeClaims: resource('persistentVolumeClaims'),
    secrets: resource('secrets'),
    pods: { ...resource('pods'), patch: trap('pods.patch') },
    configMaps: { get: trap('configMaps.get') },
    daemonRecords: { get: trap('daemonRecords.get') },
    getPersistentVolume: trap('getPersistentVolume'),
    listEvents: trap('listEvents'),
    listVolumeAttachments: trap('listVolumeAttachments'),
    growPersistentVolumeClaim: trap('growPersistentVolumeClaim'),
  };
}
