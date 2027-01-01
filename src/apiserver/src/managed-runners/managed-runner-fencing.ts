import type { ConfigMap, PersistentVolume, Pod } from './kube-client';
import { managedFencingReceiptName } from './managed-runner-resources';

/**
 * Proof that a managed runner's recorded instance has stopped, which is what the manager needs
 * before it authorizes another generation against the same volume (docs/managed-runner-design.md,
 * "Single Pod and single writer protection"). There are exactly two kinds, and the mapping's
 * `fencingReceipt` column holds the one that retired the current predecessor:
 *
 *   OBSERVED_STOP    the manager saw the kubelet report every container of that Pod UID stopped
 *                    (managed-runner-resources.ts, podStopConfirmed);
 *   FENCING_RECEIPT  an infrastructure operator fenced the node or its storage clients and left a
 *                    receipt, bound to that instance and volume, for the manager to read.
 *
 * Either one is half the gate: the Pod object must also be gone and no VolumeAttachment may hold
 * the volume before the generation advances. A heartbeat that stopped, a lease that expired, a Pod
 * object that disappeared without the kubelet's report, a cordon or a lock break prove nothing.
 *
 * A direct-attached volume (the VM shape) is never attached: a storage daemon on the node, outside the
 * Pod, holds it. The other half is then that daemon's record (`readStorageDaemonRecord`; the design's
 * "Direct-attached volumes"), written by the node plugin `blk.orbit.dev` alone and only read here. In
 * its place the gate takes a fencing receipt that covers the daemon the record's start part names, or, where
 * no usable record names one, the power-off of the node that generation ran on.
 *
 * The manager has no power over nodes or Ceph and never performs a fencing action. The receipt is
 * the operator's record of one, delivered as ConfigMap `mr-fence-<runner-uuid>` in the managed
 * namespace, key `receipt.json` — a kind of object the manager may read and may not write. The
 * format below follows the design's fault procedure: who did what to which predecessor, and an
 * independent observation that it took effect.
 *
 * On the Docker backend there is one host, whose Docker reports every container's exit itself, so a
 * receipt is only ever needed for a container that vanished unobserved (removed by hand, outside the
 * channel). The operator's record is then `HOST_PROCESS_CHECK` (DockerFencingReceiptV1): that no
 * process of that instance remains on the host and nothing holds its volume, left as
 * `<channel state>/fencing/<runner-uuid>.json`, a file the channel reads and never writes.
 */

export const FENCING_RECEIPT_KEY = 'receipt.json';
export const FENCING_RECEIPT_KIND = 'orbit.managed-runner.fencing-receipt';

/** The instance a proof is about: what the mapping recorded for the generation being retired. */
export interface ManagedRunnerPredecessor {
  runnerId: string;
  generation: number;
  podName: string;
  podUid: string;
  nodeName: string | null;
  pvcUid: string;
  volumeHandle: string;
}

/** A fencing receipt, schema version 1. Every field is required unless marked. */
export interface FencingReceiptV1 {
  schemaVersion: 1;
  kind: typeof FENCING_RECEIPT_KIND;
  /** NODE_POWER_OFF: the old node powered off through its BMC or hypervisor and kept off.
   *  STORAGE_FENCE: every client of the old node persistently blocklisted by a tested procedure.
   *  NODE_REBOOT: the node rebooted after the predecessor ran, came back with a new kernel boot ID,
   *    and the storage image was independently verified to have no watchers afterward. Never for a
   *    direct-attached volume. */
  method: 'NODE_POWER_OFF' | 'STORAGE_FENCE' | 'NODE_REBOOT';
  predecessor: {
    runnerId: string;
    generation: number;
    podName: string;
    podUid: string;
    nodeName: string;
    nodeUid: string;
    pvcUid: string;
    volumeHandle: string;
    /** The RBD image behind the volume, compared with the PV when the PV states it. */
    rbdImage: { pool: string; image: string };
  };
  /** The fencing action, as the operator performed it. */
  action: { performedBy: string; performedAt: string; description: string; reference: string };
  /** The independent observation that the action took effect. */
  verification: { observedBy: string; observedAt: string; result: 'POWERED_OFF' | 'CLIENTS_BLOCKLISTED' | 'NODE_REBOOTED'; evidenceReference: string };
  /** NODE_POWER_OFF only. */
  nodePowerOff?: { mechanism: 'BMC' | 'HYPERVISOR'; quarantined: true; quarantineReference: string };
  /** NODE_REBOOT only: post-reboot evidence that every predecessor process ended and no storage client remains. */
  nodeReboot?: {
    rebootedAt: string;
    bootedAt: string;
    bootId: string;
    storageWatchersVerifiedNoneAt: string;
    evidenceReference: string;
  };
  /** STORAGE_FENCE only. A temporary blocklist, one lock break or a token rotation is not a fence. */
  storageFence?: {
    procedureReference: string;
    blocklistedClients: Array<{ address: string; nonce: string }>;
    osdMapEpoch: number;
    propagationVerifiedAt: string;
    persistent: true;
    expiresAt: null;
    rejoinPolicy: string;
  };
}

/** The Docker backend's receipt, schema version 1: a host check of a container that vanished unobserved. */
export interface DockerFencingReceiptV1 {
  schemaVersion: 1;
  kind: typeof FENCING_RECEIPT_KIND;
  method: 'HOST_PROCESS_CHECK';
  predecessor: {
    runnerId: string;
    generation: number;
    podName: string;
    podUid: string;
    nodeName: string;
    pvcUid: string;
    volumeHandle: string;
  };
  /** What the operator checked on the host: no container or process of the instance, nothing holding its volume. */
  action: { performedBy: string; performedAt: string; description: string; reference: string };
  verification: { observedBy: string; observedAt: string; result: 'NO_PROCESS_OF_THE_INSTANCE'; evidenceReference: string };
}

/** The daemon that served a generation's direct-attached volume, as its record's start part names it. */
export interface StorageDaemonStart {
  record: string;
  node: { name: string; uid: string };
  image: { pool: string; namespace: string; name: string };
  /** Null while the plugin reserved the generation and had not yet recorded the daemon it started. */
  daemon: { unit: string; invocationId: string; pid: number; startedAt: string; rbdOpen: boolean; watcher: { address: string; nonce: string } | null } | null;
}

/** A direct-attached generation no usable record names a daemon of: the one node any daemon of it can have run on. */
export interface UnrecordedStorageDaemon {
  record: string;
  /** The node the mapping recorded for the Pod; its UID when what is left of the record still gives one. */
  node: { name: string; uid: string | null };
}

export interface ObservedStopProof {
  kind: 'OBSERVED_STOP';
  predecessor: ManagedRunnerPredecessor;
  recordedAt: string;
  /** The host reported this instance stopped because it ran out of memory. */
  outOfMemory?: true;
  /** The stopped instance's volume was direct-attached: a storage daemon outside it held the volume. */
  directAttached?: true;
  /** The operator's receipt accepted in place of that daemon's STOPPED record. */
  storageReceipt?: FencingReceiptProof;
  observation: {
    phase: string;
    containers: Array<{ name: string; state: 'terminated' | 'waiting'; exitCode?: number; finishedAt?: string }>;
  };
  /** Set when the generation advanced on this proof. */
  retiredAt?: string;
}

export interface FencingReceiptProof {
  kind: 'FENCING_RECEIPT';
  predecessor: ManagedRunnerPredecessor;
  recordedAt: string;
  /** Where it was read: the ConfigMap (Kubernetes), or the channel's receipt file (Docker). */
  source: { configMap: string; uid: string | null; resourceVersion: string | null } | { file: string };
  receipt: FencingReceiptV1 | DockerFencingReceiptV1;
  /** Direct-attached volumes only: the storage daemon the receipt was found to cover. */
  daemon?: StorageDaemonStart;
  /** In place of `daemon` when no usable record named one: the node whose power-off the receipt proves. */
  unrecordedDaemon?: UnrecordedStorageDaemon;
  retiredAt?: string;
}

export type ManagedRunnerStopProof = ObservedStopProof | FencingReceiptProof;

export function wasOutOfMemoryStop(proof: unknown): proof is ObservedStopProof {
  const observed = proof as Partial<ObservedStopProof> | null;
  return observed?.kind === 'OBSERVED_STOP' && observed.outOfMemory === true;
}

/** How far a receipt's clocks may run ahead of the manager's. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** The stored proof, if it is about exactly this predecessor and has not retired it already. */
export function stopProofFor(stored: unknown, predecessor: ManagedRunnerPredecessor): ManagedRunnerStopProof | null {
  if (!stored || typeof stored !== 'object') return null;
  const proof = stored as Partial<ManagedRunnerStopProof>;
  if ((proof.kind !== 'OBSERVED_STOP' && proof.kind !== 'FENCING_RECEIPT') || proof.retiredAt) return null;
  const p = proof.predecessor as Partial<ManagedRunnerPredecessor> | undefined;
  if (!p || p.runnerId !== predecessor.runnerId || p.generation !== predecessor.generation || p.podUid !== predecessor.podUid) return null;
  if (p.pvcUid !== predecessor.pvcUid || p.volumeHandle !== predecessor.volumeHandle) return null;
  return proof as ManagedRunnerStopProof;
}

/** The kubelet's report of a stopped Pod, as recorded. The caller has checked podStopConfirmed. */
export function observedStop(predecessor: ManagedRunnerPredecessor, pod: Pod, now: Date): ObservedStopProof {
  const statuses = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])];
  return {
    kind: 'OBSERVED_STOP',
    predecessor,
    recordedAt: now.toISOString(),
    observation: {
      phase: pod.status?.phase ?? '',
      containers: statuses.map((c) =>
        c.state?.terminated
          ? {
            name: c.name,
            state: 'terminated' as const,
            ...(c.state.terminated.exitCode !== undefined ? { exitCode: c.state.terminated.exitCode } : {}),
            ...(c.state.terminated.finishedAt ? { finishedAt: c.state.terminated.finishedAt } : {}),
          }
          : { name: c.name, state: 'waiting' as const },
      ),
    },
  };
}

/** The key of a daemon record's ConfigMap (docs/cloud-runner-microvm-contract.md §3). */
const DAEMON_RECORD_KEY = 'daemon.json';

/** A daemon record, judged against one predecessor. */
export interface StorageDaemonVerdict {
  /** Why the storage condition is not met; empty only for a bound record whose own daemon is STOPPED. */
  holders: string[];
  /** The start part, when it is complete and bound: what an operator's receipt has to cover. */
  start: StorageDaemonStart | null;
  /** Without one, the node a power-off has to cover; null when that node is not known for certain. */
  unrecorded: UnrecordedStorageDaemon | null;
  /** Which operator's receipt releases the wait, for whoever reads the holders. */
  release: string;
}

/**
 * Judge the daemon record `name` (`configMap`, or null when it is not there). It meets the storage
 * condition only when its stop part says STOPPED, it is bound field by field to `predecessor` and to
 * the RBD image of `pv`, and the stop part judged the daemon the start part names. BEFORE_RBD_OPEN requires
 * rbdOpen:false and no watcher; every successful or uncertain open uses NODE_AND_CEPH. Anything else is a
 * holder, and every problem is reported. `pv` is null only for an operator's volume switch, when the
 * recorded PV can no longer be found: the volume handle still binds the image.
 *
 * With no complete and bound start part nothing says which daemon ran, but the node is still known: the
 * plugin starts a generation's daemon only on the node its Pod was bound to, which the mapping recorded.
 * A record that names another node contradicts that, and then no node is taken for certain.
 */
export function readStorageDaemonRecord(
  name: string,
  configMap: ConfigMap | null,
  predecessor: ManagedRunnerPredecessor,
  pv: PersistentVolume | null,
): StorageDaemonVerdict {
  const held = (problems: string[], start: StorageDaemonStart | null = null, named: { name?: unknown; uid?: unknown } | null = null): StorageDaemonVerdict => {
    const filled = (v: unknown): v is string => typeof v === 'string' && !!v.trim();
    const contradicted = !start && filled(named?.name) && named.name !== predecessor.nodeName;
    const unrecorded = !start && predecessor.nodeName && !contradicted
      ? { record: name, node: { name: predecessor.nodeName, uid: filled(named?.uid) ? named.uid : null } }
      : null;
    const node = start?.node ?? unrecorded?.node;
    const watcher = start?.daemon?.watcher;
    const release = node
      ? `released by a receipt in ConfigMap ${managedFencingReceiptName(predecessor.runnerId)}: NODE_POWER_OFF of node ${node.name}${node.uid ? ` (UID ${node.uid})` : ''} for generation ${predecessor.generation}`
        + (watcher ? `, or STORAGE_FENCE listing client ${watcher.address} with nonce ${watcher.nonce}` : '')
      : `no receipt releases it: ${contradicted
        ? `the record names node ${named!.name as string}, the mapping ${predecessor.nodeName ?? 'none'}`
        : 'the mapping recorded no node'}`;
    return { holders: problems.length ? [`daemon record ${name}: ${problems.join('; ')}`] : [], start, unrecorded, release };
  };
  if (!configMap) return held(['missing']);
  let value: unknown;
  try {
    value = JSON.parse(configMap.data?.[DAEMON_RECORD_KEY] ?? '');
  } catch {
    return held([`${DAEMON_RECORD_KEY} is missing or not JSON`]);
  }

  const problems: string[] = [];
  const at = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
  const text = (path: string): string => {
    const v = at(path);
    if (typeof v === 'string' && v.trim()) return v;
    problems.push(`${path} must be a non-empty string`);
    return '';
  };
  const same = (path: string, expected: string | number | boolean, whose = 'the recorded') => {
    const v = at(path);
    if (v !== expected) problems.push(`${path} is ${JSON.stringify(v)}, not ${whose} ${JSON.stringify(expected)}`);
  };

  if (at('version') !== 1) problems.push('version must be 1');
  same('start.runner', predecessor.runnerId);
  same('start.generation', predecessor.generation);
  same('start.pod.name', predecessor.podName);
  same('start.pod.uid', predecessor.podUid);
  same('start.pvcUid', predecessor.pvcUid);
  same('start.volumeHandle', predecessor.volumeHandle);
  const node = { name: text('start.node.name'), uid: text('start.node.uid') };
  if (predecessor.nodeName) same('start.node.name', predecessor.nodeName);
  const image = { pool: text('start.image.pool'), namespace: at('start.image.namespace') as string, name: text('start.image.name') };
  if (typeof image.namespace !== 'string') problems.push('start.image.namespace must be a string');
  if (pv) {
    const { pool, imageName, radosNamespace } = pv.spec.csi?.volumeAttributes ?? {};
    if (!pool || !imageName) problems.push(`PV ${pv.metadata.name} does not state its RBD image`);
    else {
      same('start.image.pool', pool, "the PV's");
      same('start.image.name', imageName, "the PV's");
      same('start.image.namespace', radosNamespace ?? '', "the PV's");
    }
  }
  let daemon: StorageDaemonStart['daemon'] = null;
  if (at('start.daemon') != null) {
    const declaredOpen = at('start.daemon.rbdOpen');
    const rbdOpen = declaredOpen === undefined && at('start.daemon.watcher') != null ? true : declaredOpen;
    if (typeof rbdOpen !== 'boolean') problems.push('start.daemon.rbdOpen must be a boolean');
    let watcher: { address: string; nonce: string } | null = null;
    if (at('start.daemon.watcher') != null) {
      watcher = { address: text('start.daemon.watcher.address'), nonce: text('start.daemon.watcher.nonce') };
      // An unsigned 64-bit integer, which a JSON number would round.
      if (watcher.nonce && !/^\d+$/.test(watcher.nonce)) problems.push('start.daemon.watcher.nonce must be decimal digits');
    }
    if (rbdOpen === false && watcher) problems.push('start.daemon.watcher is present although rbdOpen is false');
    const pid = at('start.daemon.pid');
    if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) problems.push('start.daemon.pid must be a positive integer');
    const unit = text('start.daemon.unit');
    if (unit !== `orbit-blk-${predecessor.runnerId}.service`) problems.push(`start.daemon.unit is not the predecessor's storage unit`);
    const startedAt = text('start.daemon.startedAt');
    if (startedAt && Number.isNaN(Date.parse(startedAt))) problems.push('start.daemon.startedAt must be an ISO 8601 time');
    daemon = { unit, invocationId: text('start.daemon.invocationId'), pid: pid as number, startedAt, rbdOpen: rbdOpen === true, watcher };
  }
  const start = problems.length ? null : { record: name, node, image, daemon };

  if (!predecessor.nodeName) problems.push(`the mapping recorded no node to compare with ${node.name || 'its node'}`);
  const verdict = at('stop.verdict');
  const named = at('stop.holders');
  const holders = Array.isArray(named) ? named.map(String) : [];
  if (at('stop') == null) problems.push('its daemon is not judged stopped yet');
  else if (verdict === 'NOT_STOPPED') problems.push(`NOT_STOPPED: ${holders.join(', ') || 'no holder named'}`);
  else if (verdict !== 'STOPPED') problems.push('stop.verdict must be STOPPED or NOT_STOPPED');
  else {
    if (Number.isNaN(Date.parse(text('stop.judgedAt')))) problems.push('stop.judgedAt must be an ISO 8601 time');
    if (named != null && (!Array.isArray(named) || named.length > 0)) problems.push(`STOPPED, yet stop.holders is ${JSON.stringify(named)}`);
    if (!daemon) problems.push('STOPPED, yet its start part names no daemon');
    else {
      same('stop.daemon.invocationId', daemon.invocationId, "the start part's");
      const declaredOpen = at('start.daemon.rbdOpen') !== undefined || at('stop.daemon.rbdOpen') !== undefined;
      if (declaredOpen) same('stop.daemon.rbdOpen', daemon.rbdOpen, "the start part's");
      if (daemon.watcher) {
        same('stop.daemon.watcher.address', daemon.watcher.address, "the start part's");
        same('stop.daemon.watcher.nonce', daemon.watcher.nonce, "the start part's");
      } else if (at('stop.daemon.watcher') != null) {
        problems.push('STOPPED, yet stop.daemon has a watcher the start part does not name');
      }
      const proof = at('stop.proof');
      const legacy = at('start.daemon.rbdOpen') === undefined && at('stop.daemon.rbdOpen') === undefined && daemon.watcher !== null;
      if (proof == null) {
        if (!legacy) problems.push('stop.proof must be BEFORE_RBD_OPEN or NODE_AND_CEPH');
      } else if (proof !== 'BEFORE_RBD_OPEN' && proof !== 'NODE_AND_CEPH') {
        problems.push('stop.proof must be BEFORE_RBD_OPEN or NODE_AND_CEPH');
      } else if (proof === 'BEFORE_RBD_OPEN' && (daemon.rbdOpen || daemon.watcher)) {
        problems.push('BEFORE_RBD_OPEN requires rbdOpen:false and no watcher');
      } else if (proof === 'NODE_AND_CEPH' && !daemon.rbdOpen) {
        problems.push('NODE_AND_CEPH requires rbdOpen:true');
      }
      const checks = at('stop.checks');
      if (legacy && proof == null) {
        if (!Array.isArray(checks) || checks.length !== 4) problems.push('stop.checks must contain the legacy four observations');
      } else {
        same('stop.daemon.unit', daemon.unit, "the start part's");
        same('stop.daemon.pid', daemon.pid, "the start part's");
        same('stop.daemon.startedAt', daemon.startedAt, "the start part's");
        const imageName = [image.pool, image.namespace, image.name].filter((part) => part).join('/');
        const expected = [
          `unit ${daemon.unit} is not active`,
          `pid ${daemon.pid} (started ${daemon.startedAt}) is gone`,
          `no process on ${node.name} serves ${imageName}`,
          `unit ${daemon.unit} cgroup is empty`,
          proof === 'BEFORE_RBD_OPEN' ? `QSD has no RBD block node and never exported ${imageName}` : `ceph lists no watcher on ${imageName}`,
        ];
        if (JSON.stringify(checks) !== JSON.stringify(expected)) problems.push('stop.checks do not match the daemon and proof observations');
      }
    }
  }
  return held(problems, start, at('start.node') as { name?: unknown; uid?: unknown } | null);
}

/** The storage daemon `proof` covers by an operator's receipt, or null: then only its record says it stopped. */
export function fencedStorageDaemon(proof: ManagedRunnerStopProof): StorageDaemonStart | UnrecordedStorageDaemon | null {
  const receipt = proof.kind === 'FENCING_RECEIPT' ? proof : proof.storageReceipt;
  return receipt?.daemon ?? receipt?.unrecordedDaemon ?? null;
}

export type FencingReceiptVerdict =
  | { ok: true; proof: FencingReceiptProof }
  | { ok: false; problems: string[] };

/**
 * Read the receipt in `configMap` and accept it only if it is complete and bound to `predecessor`:
 * the same runner, generation, Pod name and UID, node, PVC UID and volume handle, and the RBD image
 * the PV names, when it names one. Every problem is reported, not just the first.
 *
 * `storage`, for a direct-attached volume, is that generation's daemon record as judged. The receipt then
 * stands in for the record, so it must also cover the daemon the record's start part names: be of that
 * node, by name and UID, and of that image; and as a STORAGE_FENCE list the daemon's own client address
 * and nonce. With no such start part the daemon's client is unknown, so no STORAGE_FENCE can be checked:
 * only a NODE_POWER_OFF of the node that generation ran on is accepted, which ends every daemon there,
 * recorded or not. A NODE_REBOOT is refused for a direct-attached volume in either case.
 */
export function readFencingReceipt(
  configMap: ConfigMap,
  predecessor: ManagedRunnerPredecessor,
  pv: PersistentVolume | null,
  now: Date,
  storage?: StorageDaemonVerdict,
): FencingReceiptVerdict {
  const problems: string[] = [];
  const raw = configMap.data?.[FENCING_RECEIPT_KEY];
  if (typeof raw !== 'string') return { ok: false, problems: [`ConfigMap ${configMap.metadata.name} has no ${FENCING_RECEIPT_KEY}`] };
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return { ok: false, problems: [`${FENCING_RECEIPT_KEY} is not JSON`] };
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problems: [`${FENCING_RECEIPT_KEY} is not an object`] };

  const at = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
  const text = (path: string): string => {
    const v = at(path);
    if (typeof v !== 'string' || !v.trim()) {
      problems.push(`${path} must be a non-empty string`);
      return '';
    }
    return v;
  };
  const time = (path: string): number => {
    const v = text(path);
    const ms = v ? Date.parse(v) : NaN;
    if (v && (!/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(ms))) problems.push(`${path} must be an ISO 8601 time`);
    else if (v && ms > now.getTime() + CLOCK_SKEW_MS) problems.push(`${path} is in the future`);
    return ms;
  };
  const same = (path: string, expected: string | number, whose = 'the recorded') => {
    const v = at(path);
    if (v !== expected) problems.push(`${path} is ${JSON.stringify(v)}, not ${whose} ${JSON.stringify(expected)}`);
  };

  if (at('schemaVersion') !== 1) problems.push('schemaVersion must be 1');
  if (at('kind') !== FENCING_RECEIPT_KIND) problems.push(`kind must be ${FENCING_RECEIPT_KIND}`);
  const method = at('method');
  if (method !== 'NODE_POWER_OFF' && method !== 'STORAGE_FENCE' && method !== 'NODE_REBOOT') {
    problems.push('method must be NODE_POWER_OFF, STORAGE_FENCE or NODE_REBOOT');
  }

  // Bound to this predecessor and this volume, field by field.
  same('predecessor.runnerId', predecessor.runnerId);
  same('predecessor.generation', predecessor.generation);
  same('predecessor.podName', predecessor.podName);
  same('predecessor.podUid', predecessor.podUid);
  same('predecessor.pvcUid', predecessor.pvcUid);
  same('predecessor.volumeHandle', predecessor.volumeHandle);
  const nodeName = text('predecessor.nodeName');
  if (predecessor.nodeName && nodeName && nodeName !== predecessor.nodeName) {
    problems.push(`predecessor.nodeName is ${JSON.stringify(nodeName)}, not the recorded ${JSON.stringify(predecessor.nodeName)}`);
  }
  text('predecessor.nodeUid');
  const pool = text('predecessor.rbdImage.pool');
  const image = text('predecessor.rbdImage.image');
  const attributes = pv?.spec.csi?.volumeAttributes ?? {};
  if (attributes.pool && pool && attributes.pool !== pool) problems.push(`predecessor.rbdImage.pool is ${JSON.stringify(pool)}, not the PV's ${JSON.stringify(attributes.pool)}`);
  if (attributes.imageName && image && attributes.imageName !== image) {
    problems.push(`predecessor.rbdImage.image is ${JSON.stringify(image)}, not the PV's ${JSON.stringify(attributes.imageName)}`);
  }

  if (storage && method === 'NODE_REBOOT') {
    problems.push('method NODE_REBOOT does not apply to a direct-attached volume: it does not keep the node out, so it does not cover the storage daemon there; NODE_POWER_OFF does');
  }
  const daemon = storage?.start;
  const unrecorded = storage?.unrecorded;
  if (storage && !daemon && !unrecorded) problems.push(`no storage daemon is known for it to cover: ${storage.holders.join('; ')}; ${storage.release}`);
  if (unrecorded) {
    if (method === 'STORAGE_FENCE') {
      problems.push(`method STORAGE_FENCE cannot be checked: ${unrecorded.record} names no client of that generation's daemon, so only NODE_POWER_OFF covers it`);
    }
    same('predecessor.nodeName', unrecorded.node.name);
    if (unrecorded.node.uid) same('predecessor.nodeUid', unrecorded.node.uid, "the daemon record's");
  }
  if (daemon) {
    same('predecessor.nodeName', daemon.node.name, "the daemon record's");
    same('predecessor.nodeUid', daemon.node.uid, "the daemon record's");
    same('predecessor.rbdImage.pool', daemon.image.pool, "the daemon record's");
    same('predecessor.rbdImage.image', daemon.image.name, "the daemon record's");
  }

  text('action.performedBy');
  text('action.description');
  text('action.reference');
  const performedAt = time('action.performedAt');
  text('verification.observedBy');
  text('verification.evidenceReference');
  const observedAt = time('verification.observedAt');
  if (observedAt < performedAt) problems.push('verification.observedAt is before action.performedAt');

  if (method === 'NODE_POWER_OFF') {
    if (at('verification.result') !== 'POWERED_OFF') problems.push('verification.result must be POWERED_OFF for NODE_POWER_OFF');
    const mechanism = at('nodePowerOff.mechanism');
    if (mechanism !== 'BMC' && mechanism !== 'HYPERVISOR') problems.push('nodePowerOff.mechanism must be BMC or HYPERVISOR');
    if (at('nodePowerOff.quarantined') !== true) problems.push('nodePowerOff.quarantined must be true: the node stays out until its stale Pods and mounts are gone');
    text('nodePowerOff.quarantineReference');
  }
  if (method === 'STORAGE_FENCE') {
    if (at('verification.result') !== 'CLIENTS_BLOCKLISTED') problems.push('verification.result must be CLIENTS_BLOCKLISTED for STORAGE_FENCE');
    text('storageFence.procedureReference');
    const clients = at('storageFence.blocklistedClients');
    if (!Array.isArray(clients) || clients.length === 0) problems.push('storageFence.blocklistedClients must list every blocklisted client');
    else if (clients.some((c) => !c || typeof c.address !== 'string' || !c.address || typeof c.nonce !== 'string' || !c.nonce)) {
      problems.push('storageFence.blocklistedClients entries need an address and a nonce');
    } else if (daemon) {
      const watcher = daemon.daemon?.watcher;
      if (!watcher) problems.push(`daemon record ${daemon.record} names no client a storage fence could cover`);
      else if (!clients.some((c) => c.address === watcher.address && c.nonce === watcher.nonce)) {
        problems.push(`storageFence.blocklistedClients does not list the storage daemon's client ${watcher.address} with nonce ${watcher.nonce}`);
      }
    }
    const epoch = at('storageFence.osdMapEpoch');
    if (typeof epoch !== 'number' || !Number.isInteger(epoch) || epoch < 1) problems.push('storageFence.osdMapEpoch must be a positive integer');
    const propagated = time('storageFence.propagationVerifiedAt');
    if (propagated < performedAt) problems.push('storageFence.propagationVerifiedAt is before action.performedAt');
    if (at('storageFence.persistent') !== true) problems.push('storageFence.persistent must be true: a temporary blocklist is not a fence');
    if (at('storageFence.expiresAt') !== null) problems.push('storageFence.expiresAt must be null: an expiring blocklist is not a fence');
    text('storageFence.rejoinPolicy');
  }

  if (method === 'NODE_REBOOT') {
    if (at('verification.result') !== 'NODE_REBOOTED') problems.push('verification.result must be NODE_REBOOTED for NODE_REBOOT');
    const rebootedAt = time('nodeReboot.rebootedAt');
    const bootedAt = time('nodeReboot.bootedAt');
    if (bootedAt < rebootedAt) problems.push('nodeReboot.bootedAt is before nodeReboot.rebootedAt');
    text('nodeReboot.bootId');
    const watchersVerifiedAt = time('nodeReboot.storageWatchersVerifiedNoneAt');
    if (watchersVerifiedAt < bootedAt) problems.push('nodeReboot.storageWatchersVerifiedNoneAt is before nodeReboot.bootedAt');
    text('nodeReboot.evidenceReference');
  }

  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    proof: {
      kind: 'FENCING_RECEIPT',
      predecessor,
      recordedAt: now.toISOString(),
      source: {
        configMap: configMap.metadata.name,
        uid: configMap.metadata.uid ?? null,
        resourceVersion: configMap.metadata.resourceVersion ?? null,
      },
      receipt: value as FencingReceiptV1,
      ...(daemon ? { daemon } : {}),
      ...(unrecorded ? { unrecordedDaemon: unrecorded } : {}),
    },
  };
}

/**
 * Read a Docker backend receipt (DockerFencingReceiptV1, from `source`) and accept it only if it is
 * complete and bound to `predecessor` field by field: the same runner, generation, container name and
 * instance UID, host, volume UID and volume handle. Every problem is reported, not just the first.
 */
export function readDockerFencingReceipt(value: unknown, source: string, predecessor: ManagedRunnerPredecessor, now: Date): FencingReceiptVerdict {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problems: [`${source} is not an object`] };
  const problems: string[] = [];
  const at = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
  const text = (path: string): string => {
    const v = at(path);
    if (typeof v !== 'string' || !v.trim()) {
      problems.push(`${path} must be a non-empty string`);
      return '';
    }
    return v;
  };
  const time = (path: string): number => {
    const v = text(path);
    const ms = v ? Date.parse(v) : NaN;
    if (v && (!/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(ms))) problems.push(`${path} must be an ISO 8601 time`);
    else if (v && ms > now.getTime() + CLOCK_SKEW_MS) problems.push(`${path} is in the future`);
    return ms;
  };
  const same = (path: string, expected: string | number | null) => {
    const v = at(path);
    if (v !== expected) problems.push(`${path} is ${JSON.stringify(v)}, not the recorded ${JSON.stringify(expected)}`);
  };
  if (at('schemaVersion') !== 1) problems.push('schemaVersion must be 1');
  if (at('kind') !== FENCING_RECEIPT_KIND) problems.push(`kind must be ${FENCING_RECEIPT_KIND}`);
  if (at('method') !== 'HOST_PROCESS_CHECK') problems.push('method must be HOST_PROCESS_CHECK on the Docker backend');
  same('predecessor.runnerId', predecessor.runnerId);
  same('predecessor.generation', predecessor.generation);
  same('predecessor.podName', predecessor.podName);
  same('predecessor.podUid', predecessor.podUid);
  same('predecessor.nodeName', predecessor.nodeName);
  same('predecessor.pvcUid', predecessor.pvcUid);
  same('predecessor.volumeHandle', predecessor.volumeHandle);
  text('action.performedBy');
  text('action.description');
  text('action.reference');
  const performedAt = time('action.performedAt');
  text('verification.observedBy');
  text('verification.evidenceReference');
  const observedAt = time('verification.observedAt');
  if (observedAt < performedAt) problems.push('verification.observedAt is before action.performedAt');
  if (at('verification.result') !== 'NO_PROCESS_OF_THE_INSTANCE') problems.push('verification.result must be NO_PROCESS_OF_THE_INSTANCE');
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    proof: { kind: 'FENCING_RECEIPT', predecessor, recordedAt: now.toISOString(), source: { file: source }, receipt: value as DockerFencingReceiptV1 },
  };
}
