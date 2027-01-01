import type { ManagedRunner } from '@prisma/client';

import {
  KubeAmbiguousError,
  KubeApiError,
  KubeUnreachableError,
  isRetryableKubeError,
  type KubeEvent,
  type ManagedKubeClient,
  type PersistentVolume,
  type PersistentVolumeClaim,
  type Pod,
  type PodContainerStatus,
  type Secret,
} from './kube-client';
import { redactSecrets } from '../common/secret-redaction';
import { LEGACY_MANAGED_ADMISSION_DENIAL_MARKER, MANAGED_ADMISSION_DENIAL_MARKER, podImages } from './managed-runner-admission';
import {
  ManagedRunnerConflict,
  type ManagedCredential,
  type ManagedDriveMountDelivery,
  type ManagedFencingReceipt,
  type ManagedImageChannel,
  type ManagedInstance,
  type ManagedReplacementVolume,
  type ManagedRunnerBackend,
  type ManagedRunnerBackendFailure,
  type ManagedRunnerBackendTerms,
  type ManagedVolume,
  type ManagedVolumeBacking,
  type ManagedVolumeGrowth,
  type VerifiedVolume,
} from './managed-runner-backend';
import {
  capacityBudget,
  computeShare,
  quantityUnits,
  readReservation,
  storageQuantity,
  type CapacityBudget,
  type ComputeAmounts,
  type StorageAmounts,
} from './managed-runner-capacity';
import {
  observedStop,
  readFencingReceipt,
  readStorageDaemonRecord,
  type ManagedRunnerPredecessor,
  type ObservedStopProof,
  type StorageDaemonVerdict,
} from './managed-runner-fencing';
import { selectsVm, type ManagedRunnerProfile } from './managed-runner-profile';
import {
  MANAGED_POD_TERMINATION_GRACE_SECONDS,
  MANAGED_STOP_REPORT_FINALIZER,
  OWNER_ANNOTATION,
  RUNNER_ANNOTATION,
  bootstrapCredentialOf,
  buildDriveMountSecret,
  buildManagedRunnerPod,
  isManagedVmPod,
  driveMountSecretName,
  buildManagedPvc,
  buildManagedSecret,
  managedAdmissionProbeName,
  managedFencingReceiptName,
  managedPodName,
  managedPvcName,
  managedSecretName,
  managedVmSecretName,
  podHeldForStopReport,
  podIdentityProblem,
  podStopConfirmed,
  stopReportAbandoned,
  storageDaemonRecordName,
  podTerminated,
  pvIdentityProblem,
  pvcIdentityProblem,
  secretGeneration,
  secretIdentityProblem,
  type ManagedRunnerIdentity,
} from './managed-runner-resources';
import { profileDefaultSize, runnerVolumeBytes, sizedProfile, type ManagedRunnerSized, type ManagedRunnerSizeAmounts } from './managed-runner-size';
import { schedulerMessage, unschedulableSince } from './sandbox-queue';
import { eventTime, quoteKubernetes } from './sandbox-stuck-reason';

/**
 * The Kubernetes + Ceph RBD backend (docs/managed-runner-design.md): the managed runner's objects in
 * the one namespace a profile names, through the narrow client of kube-client.ts.
 *
 *   data volume   PVC `mr-data-<runner uuid>` (storage/pvc.template.json), bound to a Ceph-CSI PV
 *   credential    Secret `mr-boot-<runner uuid>`, the runner credential of one generation; a VM-shaped
 *                 generation's has its own name, `mr-boot-<runner uuid>-<generation>`
 *   instance      bare Pod `mr-<runner uuid>` (runner-pod.yaml.example), behind the admission guard
 *   stop report   the kubelet's terminal container states (podStopConfirmed), kept on the Pod by the
 *                 manager's finalizer until the manager has recorded them, whoever deleted it
 *   stop          the Pod deleted by UID with its termination grace (`stopInstance`), for the owner's
 *                 Update Now (`ownerStopsOnly`) and for a VM-shaped Pod whose volume can no longer mount
 *   released      no VolumeAttachment names the volume's PV; for a VM-shaped generation, whose volume is never
 *                 attached, its storage daemon's record says STOPPED (`storageDaemonHolders`)
 *   fencing       an operator's receipt in ConfigMap `mr-fence-<runner uuid>`
 *   capacity      the profile's budget, pooled by cluster key and namespace
 *   a switch      an operator's restored claim under the runner's name, judged as its replacement, and the
 *                 recorded PV's attachments, found by its UID and handle (`readReplacement`, `recordedVolumeHolders`)
 *
 * Every method makes the calls the manager made itself before this interface existed, in the same
 * order, with the same identity checks and messages; T04 added the stop-report finalizer's removal
 * to `removeInstance`, and an API server that cannot be reached at all, which spends no attempt.
 */

const TERMS: ManagedRunnerBackendTerms = {
  volume: 'PVC',
  backing: 'PV',
  credential: 'Secret',
  instance: 'Pod',
  stopReport: "its kubelet's report",
};

/** What this backend's observations carry for its own later calls. */
interface KubeVolume extends ManagedVolume {
  readonly pvc: PersistentVolumeClaim;
}
interface KubeBacking extends ManagedVolumeBacking {
  readonly pv: PersistentVolume;
}
interface KubeCredential extends ManagedCredential {
  readonly secret: Secret;
}
interface KubeInstance extends ManagedInstance {
  readonly pod: Pod;
}
interface KubeReplacement extends ManagedReplacementVolume {
  readonly backing: KubeBacking | null;
}

function volumeOf(pvc: PersistentVolumeClaim): KubeVolume {
  return { uid: pvc.metadata.uid!, boundTo: pvc.status?.phase === 'Bound' && pvc.spec.volumeName ? pvc.spec.volumeName : null, pvc };
}

function credentialOf(secret: Secret): KubeCredential {
  const said = secret.metadata.annotations ?? {};
  return {
    ownerId: said[OWNER_ANNOTATION],
    runnerId: said[RUNNER_ANNOTATION],
    generation: secretGeneration(secret),
    token: bootstrapCredentialOf(secret),
    removing: !!secret.metadata.deletionTimestamp,
    secret,
  };
}

/**
 * The kubelet's eviction for local storage: the Pod's emptyDir (/tmp) or its containers' writable layers over their
 * limit ("Usage of EmptyDir volume \"tmp\" exceeds the limit \"1Gi\".", "Pod ephemeral local storage usage exceeds the
 * total limit of containers 1Gi."), or the node low on it ("The node was low on resource: ephemeral-storage."). An
 * eviction for memory or anything else is not one.
 */
const STORAGE_EVICTION = /ephemeral|EmptyDir/i;

/**
 * How a terminal Pod ended, by the kubelet's container states: the runner's exit code, and whether a
 * container ended killed (137) with the runtime's OOMKilled reason — which, like Docker's flag, is
 * also given for a container in which only a child process was killed. A Pod the kubelet evicted for
 * local storage (`reason` Evicted) also says `storageFull`, with or without a container state.
 */
function exitOf(pod: Pod): ManagedInstance['exit'] {
  if (!podTerminated(pod)) return null;
  const storageFull = pod.status?.reason === 'Evicted' && STORAGE_EVICTION.test(pod.status?.message ?? '');
  const ended = (statuses: PodContainerStatus[] | undefined) => (statuses ?? []).flatMap((c) => (c.state?.terminated ? [c.state.terminated] : []));
  const runner = ended(pod.status?.containerStatuses);
  const all = [...ended(pod.status?.initContainerStatuses), ...runner];
  if (all.length === 0) return storageFull ? { code: null, outOfMemory: false, storageFull } : null;
  return {
    code: (isManagedVmPod(pod) ? runner[0]?.exitCode : (runner[0] ?? all[0]).exitCode) ?? null,
    outOfMemory: all.some((t) => t.reason === 'OOMKilled' && t.exitCode === 137),
    ...(storageFull ? { storageFull } : {}),
    ...(isManagedVmPod(pod) && runner[0]?.message ? { message: runner[0].message.slice(0, DETAIL_MAX) } : {}),
  };
}

/**
 * Why `pv` was not made for `pvc`, or null when it was. A dynamically provisioned PV is created after its claim;
 * one created before the claim was bound to something else first — a retained volume of another claim, rebound by
 * hand — and is no restore made for this one. Both stamps are the API server's.
 */
function madeForAnother(pv: PersistentVolume, pvc: PersistentVolumeClaim): string | null {
  const made = Date.parse(pv.metadata.creationTimestamp ?? '');
  const claimed = Date.parse(pvc.metadata.creationTimestamp ?? '');
  if (Number.isNaN(made) || Number.isNaN(claimed)) return `when PV ${pv.metadata.name} was made, against PVC ${pvc.metadata.name}, cannot be told`;
  if (made >= claimed) return null;
  return `PV ${pv.metadata.name} was created at ${pv.metadata.creationTimestamp}, before PVC ${pvc.metadata.name} (${pvc.metadata.creationTimestamp}): it was made for another claim first`;
}

/** How much of the cluster's answer a stored failure detail keeps. */
const DETAIL_MAX = 1000;

/** The waiting reasons the kubelet gives a container it is still making: its image being pulled, the container created. */
const PREPARING_REASONS: ReadonlySet<string> = new Set(['ContainerCreating', 'PodInitializing']);

/**
 * Pending on a node, with no container reporting anything but that it is still being made. An error the kubelet
 * reports — ErrImagePull, ImagePullBackOff, CreateContainerConfigError, an init container's CrashLoopBackOff — or a
 * Pod no node took is not preparing: the startup deadline still applies to it.
 */
function podPreparing(pod: Pod): boolean {
  if (pod.status?.phase !== 'Pending' || !pod.spec.nodeName || pod.metadata.deletionTimestamp) return false;
  const statuses = [...(pod.status.initContainerStatuses ?? []), ...(pod.status.containerStatuses ?? [])];
  return statuses.every((status) => {
    if (status.state?.running) return true;
    if (status.state?.terminated) return status.state.terminated.exitCode === 0;
    const reason = status.state?.waiting?.reason;
    return !reason || PREPARING_REASONS.has(reason);
  });
}

/**
 * A VM-shaped Pod on its node whose volumes are not mounted: the kubelet makes a Pod's sandbox only once they are, and
 * says so in its `PodReadyToStartContainers` condition.
 */
function podMounting(pod: Pod): boolean {
  return isManagedVmPod(pod) && podPreparing(pod)
    && ![...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])].some((c) => c.state?.running || c.state?.terminated)
    && !(pod.status?.conditions ?? []).some((c) => c.type === 'PodReadyToStartContainers' && c.status === 'True');
}

/** What the kubelet and the gRPC client put before a CSI driver's own words in a FailedMount event. */
const MOUNT_FAILURE_PREFIX = /^MountVolume\.\w+ failed for volume "blk" : (?:rpc error: code = \w+ desc = )?/;
/** The plugin's answer to every publish after a failed one (src/blk-csi/driver.go): it hides why that one failed. */
const SEALED_RECORD = /record is sealed; a new generation is needed/;
/** A Ceph key, or any other padded base64 of a key's length. */
const BASE64_KEY = /[A-Za-z0-9+/]{20,}={1,2}/g;

/**
 * Why `pod`'s direct-attached volume does not mount: the storage plugin's own words in the latest FailedMount event about
 * that volume, with addresses, the node's and the volume's names and anything like a secret taken out, at most
 * STUCK_QUOTE_MAX characters. Null when there is none.
 */
export function volumeMountFailure(pod: Pod, events: KubeEvent[]): string | null {
  const latest = events
    .filter((e) => e.reason === 'FailedMount' && MOUNT_FAILURE_PREFIX.test(e.message ?? '') && !SEALED_RECORD.test(e.message!))
    .reduce<KubeEvent | null>((best, e) => (!best || eventTime(e) >= eventTime(best) ? e : best), null);
  if (!latest) return null;
  const said = redactSecrets(latest.message!.replace(MOUNT_FAILURE_PREFIX, '')).text.replace(BASE64_KEY, '[redacted]');
  const image = podImages(pod)[0];
  return quoteKubernetes(undefined, said, { imageRef: image, defaultImage: image, nodeNames: [pod.spec.nodeName ?? ''] }) || null;
}

/** Since when the scheduler has found no node with room for `pod`, and what it said; null when it has not refused it. */
function unschedulableOf(pod: Pod): { since: Date; detail: string } | null {
  const since = unschedulableSince(pod);
  return since ? { since, detail: schedulerMessage(pod) } : null;
}

/**
 * Whether the next Pod for `mapping` may omit the root `private-volume-directories` (`init-volume`)
 * initContainer: only when the current volume is already confirmed initialized (`volumeInitializedAt`
 * is set) and this is a fresh start (`attempt === 0`, never a retry).
 */
export function shouldOmitVolumeInit(mapping: Pick<ManagedRunner, 'volumeInitializedAt' | 'attempt'>): boolean {
  return mapping.volumeInitializedAt != null && mapping.attempt === 0;
}

/** `pod` as an instance, `image` being the one the profile names now, `revision` its source commit and `version` the
 *  release it was published for, if known. */
function instanceOf(pod: Pod, image: string, revision?: string, version?: string): KubeInstance {
  const terminated = podTerminated(pod);
  const previous = podImages(pod).find((made) => made !== image);
  const initContainers = Array.isArray(pod.spec.initContainers) ? pod.spec.initContainers : [];
  const omittedVolumeInit = !isManagedVmPod(pod) && !initContainers.some((c) => (c as { name?: unknown }).name === 'private-volume-directories');
  return {
    name: pod.metadata.name,
    ...(isManagedVmPod(pod) ? { vmShape: true as const } : {}),
    uid: pod.metadata.uid!,
    node: pod.spec.nodeName ?? null,
    phase: pod.status?.phase,
    running: pod.status?.phase === 'Running',
    preparing: podPreparing(pod),
    ...(podMounting(pod) ? { mounting: true as const } : {}),
    unschedulable: unschedulableOf(pod),
    terminated,
    stopConfirmed: podStopConfirmed(pod),
    // A deleted Pod that has ended and that the stop-report finalizer still holds does not go by
    // itself: it waits for the manager, which records its stop and then removes it (`removeInstance`).
    removing: !!pod.metadata.deletionTimestamp && !(terminated && podHeldForStopReport(pod)),
    exit: exitOf(pod),
    ...(previous
      ? { previousImage: previous, ...(revision ? { currentImageRevision: revision } : {}), ...(version ? { currentImageVersion: version } : {}) }
      : {}),
    ...(omittedVolumeInit ? { omittedVolumeInit: true } : {}),
    pod,
  };
}

export class KubernetesBackend implements ManagedRunnerBackend {
  readonly name = 'kubernetes';
  readonly terms = TERMS;
  readonly location: { readonly clusterKey: string; readonly namespace: string };
  readonly rollImage: string;
  readonly stableImage?: string;
  readonly stableImageVersion?: string;
  readonly driveMount?: ManagedDriveMountDelivery;
  readonly ownerStopsOnly = true as const;

  constructor(
    private readonly kube: ManagedKubeClient,
    private readonly profile: ManagedRunnerProfile,
  ) {
    this.location = { clusterKey: profile.clusterKey, namespace: profile.kubernetes.namespace };
    this.rollImage = profile.runner.image;
    if (profile.runner.stableImage) this.stableImage = profile.runner.stableImage;
    if (profile.runner.stableImage && profile.runner.stableImageVersion) this.stableImageVersion = profile.runner.stableImageVersion;
    if (profile.files) {
      const secrets = kube.driveSecrets;
      if (!secrets) throw new Error(`the profile gives runners the drive, but the client cannot reach namespace ${profile.files.namespace}`);
      const namespace = profile.files.namespace;
      this.driveMount = {
        name: `Secret ${namespace}/mrf-<runner uuid>`,
        read: async (mapping) => {
          const secret = await secrets.get(driveMountSecretName(mapping.runnerId));
          return secret ? credentialOf(secret) : null;
        },
        deliver: async (mapping, token) =>
          credentialOf(await this.createOrReadBack(secrets, buildDriveMountSecret(this.identity(mapping), namespace, token))),
        remove: async (mapping, credential) => {
          await secrets.delete(driveMountSecretName(mapping.runnerId), { uid: (credential as KubeCredential).secret.metadata.uid });
        },
      };
    }
  }

  names(runnerId: string) {
    return { volume: managedPvcName(runnerId), instance: managedPodName(runnerId), credential: managedSecretName(runnerId) };
  }

  capacityBudget(): CapacityBudget {
    return capacityBudget(this.profile);
  }

  computeShare(mapping?: ManagedRunnerSized): ComputeAmounts {
    return computeShare(sizedProfile(this.profile, mapping), selectsVm(this.profile, mapping));
  }

  standardSize(): ManagedRunnerSizeAmounts {
    return profileDefaultSize(this.profile);
  }

  storageShare(mapping?: ManagedRunnerSized): StorageAmounts {
    return { durableBytes: runnerVolumeBytes(this.profile, mapping) };
  }

  // ── the data volume ────────────────────────────────────────────────────────────────────────

  async readVolume(mapping: ManagedRunner): Promise<KubeVolume | null> {
    const pvc = await this.kube.persistentVolumeClaims.get(mapping.pvcName);
    return pvc ? volumeOf(pvc) : null;
  }

  /** The claim asks for the size its storage share was taken at (admission takes it first), or its size's share. */
  async createVolume(mapping: ManagedRunner, options: { volumeName?: string } = {}): Promise<KubeVolume> {
    const bytes = readReservation(mapping.reservation)?.storage?.durableBytes ?? this.storageShare(mapping).durableBytes;
    const pvc = buildManagedPvc(this.identity(mapping), this.profile, options.volumeName, storageQuantity(bytes));
    return volumeOf(await this.createOrReadBack(this.kube.persistentVolumeClaims, pvc));
  }

  /**
   * A claim asking for less than `bytes` is raised to it by a JSON Patch that tests its UID first, so only the claim
   * verified this pass is changed (`growing`, asked). The CSI resizer (Ceph-CSI's `csi-resizer`) grows the RBD image and
   * the PV; the kubelet grows the XFS filesystem when the next Pod mounts it. Until the PV is that large the volume is
   * `growing`, so no Pod mounts it before the image has grown. Refused by the API server (403: no `patch` on claims, a
   * StorageClass without `allowVolumeExpansion`, a quota; 422: the claim is not the one read), it is `refused` and the
   * Pod starts on the volume as it is. Never shrinks: a claim asking for as much or more is left as it is.
   */
  async growVolume(mapping: ManagedRunner, verified: VerifiedVolume, bytes: number): Promise<ManagedVolumeGrowth> {
    const { pvc } = verified.volume as KubeVolume;
    const asked = quantityUnits(pvc.spec.resources?.requests?.storage ?? '');
    if (asked === null) return { state: 'ready' };
    if (asked < bytes) {
      try {
        await this.kube.growPersistentVolumeClaim(mapping.pvcName, pvc.metadata.uid!, storageQuantity(bytes));
      } catch (error) {
        if (error instanceof KubeApiError && (error.status === 403 || error.status === 422)) {
          return { state: 'refused', from: asked, to: bytes, detail: error.message };
        }
        throw error;
      }
      return { state: 'growing', asked: true, from: asked, to: bytes };
    }
    const grown = quantityUnits((verified.backing as KubeBacking).pv.spec.capacity?.storage ?? '');
    return grown !== null && grown < bytes ? { state: 'growing', asked: false, from: grown, to: bytes } : { state: 'ready' };
  }

  volumeProblem(volume: KubeVolume, mapping: ManagedRunner): string | null {
    return pvcIdentityProblem(volume.pvc, this.identity(mapping), this.profile, mapping.pvcUid);
  }

  async readBacking(volume: ManagedVolume): Promise<KubeBacking | null> {
    const pv = await this.kube.getPersistentVolume(volume.boundTo!);
    return pv ? { uid: pv.metadata.uid!, handle: pv.spec.csi?.volumeHandle as string, pv } : null;
  }

  async volumeReady(mapping: ManagedRunner): Promise<boolean> {
    const volume = await this.readVolume(mapping);
    return !!volume?.boundTo && (await this.readBacking(volume)) !== null;
  }

  backingProblem(backing: KubeBacking, mapping: ManagedRunner): string | null {
    return pvIdentityProblem(backing.pv, mapping.pvcUid!, this.profile, { pvUid: mapping.pvUid, volumeHandle: mapping.volumeHandle });
  }

  async volumeHolders({ volume }: VerifiedVolume): Promise<string[]> {
    const attachments = await this.kube.listVolumeAttachments();
    return attachments.filter((va) => va.spec.source.persistentVolumeName === volume.boundTo).map((va) => va.metadata.name);
  }

  async storageDaemonHolders(mapping: ManagedRunner, predecessor: ManagedRunnerPredecessor, backing: KubeBacking | null): Promise<string[] | null> {
    if (!this.directAttached(mapping)) return null;
    const { holders, release } = await this.storageDaemon(predecessor, backing);
    return holders.map((holder) => `${holder.slice(0, DETAIL_MAX)}; ${release}`);
  }

  async mountFailure(instance: KubeInstance): Promise<string | null> {
    return volumeMountFailure(instance.pod, await this.kube.listEvents(`involvedObject.uid=${instance.uid}`));
  }

  /**
   * Whether the recorded instance is VM-shaped. `mapping.vmShape` is what the next one will be, and may change while
   * this one runs; what this one is, its compute share records for as long as it is recorded, and its own Pod said
   * when its stop was observed.
   */
  private directAttached(mapping: ManagedRunner): boolean {
    const stop = mapping.fencingReceipt as Partial<ObservedStopProof> | null;
    if (stop?.directAttached && stop.predecessor?.podUid === mapping.podUid) return true;
    const compute = readReservation(mapping.reservation)?.compute;
    return compute ? (compute.vmShape ?? !!compute.kvmSlots) : mapping.vmShape;
  }

  private async storageDaemon(predecessor: ManagedRunnerPredecessor, backing: KubeBacking | null): Promise<StorageDaemonVerdict> {
    const name = storageDaemonRecordName(predecessor.runnerId, predecessor.generation);
    return readStorageDaemonRecord(name, await this.kube.daemonRecords.get(name), predecessor, backing?.pv ?? null);
  }

  /**
   * The PV is Retained (deploy/managed-runner/storage), so deleting the claim alone would leave the disk: its reclaim
   * policy is first changed to Delete, then the claim is deleted by its UID, and the CSI provisioner deletes the image
   * and the PV. Needs `patch` on persistentvolumes and `delete` on persistentvolumeclaims, which the admission guard
   * bounds to the volume of a mapping that is DELETING (`decideVolumePoolClaimDelete`, `decideVolumePoolPvUpdate`).
   */
  async deleteVolume(mapping: ManagedRunner, boundTo: string | null): Promise<string | null> {
    const pvc = await this.kube.persistentVolumeClaims.get(mapping.pvcName);
    const problem = pvc && pvcIdentityProblem(pvc, this.identity(mapping), this.profile, mapping.pvcUid);
    if (problem) throw new ManagedRunnerConflict('PVC_CONFLICT', problem);
    const claimUid = pvc?.metadata.uid ?? mapping.pvcUid;
    // The name the external provisioner gives a claim's PV, for a claim that had gone before this was first asked.
    const pvName = pvc?.spec.volumeName ?? boundTo ?? (claimUid ? `pvc-${claimUid}` : null);
    const pv = pvName ? await this.kube.getPersistentVolume(pvName) : null;
    if (pv) {
      const foreign = pvIdentityProblem(pv, claimUid!, this.profile, { pvUid: mapping.pvUid, volumeHandle: mapping.volumeHandle });
      if (foreign) throw new ManagedRunnerConflict('PV_CONFLICT', foreign);
      const attached = (await this.kube.listVolumeAttachments()).filter((va) => va.spec.source.persistentVolumeName === pvName);
      if (attached.length > 0) return `PV ${pvName} is still attached to ${attached.map((va) => va.spec.nodeName).join(', ')}`;
      if (pv.spec.persistentVolumeReclaimPolicy !== 'Delete') {
        if (!this.kube.patchPersistentVolume) throw new ManagedRunnerConflict('PV_CONFLICT', 'this cluster client cannot change a PV');
        await this.kube.patchPersistentVolume(pvName!, [
          { op: 'test', path: '/metadata/uid', value: pv.metadata.uid },
          { op: 'test', path: '/spec/claimRef/uid', value: claimUid },
          { op: 'replace', path: '/spec/persistentVolumeReclaimPolicy', value: 'Delete' },
        ]);
      }
    }
    if (pvc && !pvc.metadata.deletionTimestamp) await this.kube.persistentVolumeClaims.delete(mapping.pvcName, { uid: pvc.metadata.uid });
    if (pvc && (await this.kube.persistentVolumeClaims.get(mapping.pvcName))) return `PVC ${mapping.pvcName} is still being deleted`;
    if (pv && (await this.kube.getPersistentVolume(pvName!))) return `PV ${pvName} is still being deleted`;
    return null;
  }

  // ── an operator's switch to a restored volume ──────────────────────────────────────────────

  /**
   * The claim now under the runner's name, judged as the restored volume an operator switches the mapping to
   * (managed-runner-manager.ts, `switchVolume`): the marks every pass checks the mapping's claim for
   * (`pvcIdentityProblem`, its own UID in the recorded one's place), its PV's binding (`pvIdentityProblem`, with
   * nothing of the old PV recorded) and whether that PV was made for it (`madeForAnother`).
   */
  async readReplacement(mapping: ManagedRunner): Promise<KubeReplacement | null> {
    const pvc = await this.kube.persistentVolumeClaims.get(mapping.pvcName);
    if (!pvc) return null;
    const volume = volumeOf(pvc);
    const removing = !!pvc.metadata.deletionTimestamp;
    const marks = pvcIdentityProblem(pvc, this.identity(mapping), this.profile, null);
    const pv = volume.boundTo ? await this.kube.getPersistentVolume(volume.boundTo) : null;
    if (!pv) return { volume, backing: null, removing, problem: marks, foreign: null };
    const backing: KubeBacking = { uid: pv.metadata.uid!, handle: pv.spec.csi?.volumeHandle as string, pv };
    const problem = marks ?? pvIdentityProblem(pv, volume.uid, this.profile, { pvUid: null, volumeHandle: null });
    return { volume, backing, removing, problem, foreign: madeForAnother(pv, pvc) };
  }

  /**
   * The VolumeAttachments of the mapping's recorded PV, found by the PV UID and volume handle the mapping records:
   * the claim under its name is the restored one now, bound to another PV. Every attachment of the restored PV's
   * CSI driver but that PV's own is read back to its PV; one whose PV cannot be read is counted, since it may be
   * the recorded one.
   */
  async recordedVolumeHolders(mapping: ManagedRunner, replacement: KubeReplacement): Promise<string[]> {
    const driver = replacement.backing?.pv.spec.csi?.driver;
    const holders: string[] = [];
    for (const va of await this.kube.listVolumeAttachments()) {
      const name = va.spec.source.persistentVolumeName;
      if (!name || name === replacement.volume.boundTo || (driver && va.spec.attacher !== driver)) continue;
      const pv = await this.kube.getPersistentVolume(name);
      if (!pv) holders.push(`${va.metadata.name} on node ${va.spec.nodeName} (its PV ${name} cannot be read)`);
      else if (pv.metadata.uid === mapping.pvUid || pv.spec.csi?.volumeHandle === mapping.volumeHandle) {
        holders.push(`${va.metadata.name} on node ${va.spec.nodeName} (PV ${name})`);
      }
    }
    return holders;
  }

  // ── the bootstrap credential ───────────────────────────────────────────────────────────────

  /**
   * The runc shape's Secret has one name, a VM-shaped generation's one of its own. Where the profile has a VM shape,
   * every name one may be left under is read: this generation's, the one before's, and the runc shape's, since a runner
   * may change shape. None is older: a generation advances only past a recorded Pod, which was made only once the
   * Secrets before its own were removed.
   */
  async readCredential(mapping: ManagedRunner): Promise<KubeCredential | null> {
    const { runnerId, generation, podUid } = mapping;
    const read = (name: string) => this.kube.secrets.get(name);
    if (!this.profile.runner.vm) {
      const secret = await read(managedSecretName(runnerId));
      return secret ? credentialOf(secret) : null;
    }
    const [fixed, own, previous] = await Promise.all([
      read(managedSecretName(runnerId)),
      read(managedVmSecretName(runnerId, generation)),
      !podUid && generation > 1 ? read(managedVmSecretName(runnerId, generation - 1)) : null,
    ]);
    // A recorded Pod reads the one its shape had when it was made, whatever the mapping's shape is now.
    const [current, other] = podUid || selectsVm(this.profile, mapping) ? [own, fixed] : [fixed, own];
    if (podUid) return current ?? other ? credentialOf((current ?? other)!) : null;
    const retired = previous ?? other;
    if (retired) return { ...credentialOf(retired), retired: true };
    return current ? credentialOf(current) : null;
  }

  async issueCredential(mapping: ManagedRunner, token: string, driveToken?: string): Promise<KubeCredential> {
    return credentialOf(await this.createOrReadBack(this.kube.secrets, buildManagedSecret(this.identity(mapping), token, driveToken)));
  }

  credentialProblem(credential: KubeCredential, mapping: ManagedRunner): string | null {
    const problem = secretIdentityProblem(credential.secret, this.identity(mapping));
    if (problem) return problem;
    if (selectsVm(this.profile, mapping) && !credential.secret.data?.['drive-token']) return 'the VM bootstrap Secret carries no drive credential';
    return null;
  }

  async removeCredential(_mapping: ManagedRunner, credential: KubeCredential): Promise<void> {
    await this.kube.secrets.delete(credential.secret.metadata.name, { uid: credential.secret.metadata.uid });
  }

  // ── the instance ───────────────────────────────────────────────────────────────────────────

  async readInstance(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<KubeInstance | null> {
    const pod = await this.kube.pods.get(managedPodName(mapping.runnerId));
    if (!pod) return null;
    if (isManagedVmPod(pod)) {
      const vm = this.profile.runner.vm;
      return instanceOf(pod, vm?.enabled ? vm.image : podImages(pod)[0]);
    }
    const { image, revision, version } = this.pinned(channel);
    return instanceOf(pod, image, revision, version);
  }

  /**
   * Proof that the environment's admission guard is in force (managed-runner-admission.ts): a dry
   * run of a Pod it must refuse — this generation's template under another name — comes back
   * refused by it. Admitted, or refused by anything else, nothing is created.
   */
  async requireInstanceGuard(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<void> {
    const probe = buildManagedRunnerPod(this.identity(mapping), mapping.pvcUid!, sizedProfile(this.profile, mapping), {
      vmShape: mapping.vmShape, volumeInitializedAt: mapping.volumeInitializedAt,
      omitVolumeInit: shouldOmitVolumeInit(mapping),
      image: this.pinned(channel).image,
    });
    probe.metadata.name = managedAdmissionProbeName(mapping.runnerId);
    try {
      await this.kube.pods.create(probe, { dryRun: true });
    } catch (error) {
      if (error instanceof KubeApiError
        && (error.message.includes(MANAGED_ADMISSION_DENIAL_MARKER) || error.message.includes(LEGACY_MANAGED_ADMISSION_DENIAL_MARKER))) return;
      if (isRetryableKubeError(error)) throw error;
      throw new ManagedRunnerConflict('ADMISSION_GUARD_UNVERIFIED', `the admission probe was refused, but not by the guard: ${(error as Error).message}`);
    }
    throw new ManagedRunnerConflict('ADMISSION_GUARD_MISSING', 'a Pod the single-Pod admission guard must refuse was admitted by a dry run');
  }

  async createInstance(mapping: ManagedRunner, channel?: ManagedImageChannel): Promise<KubeInstance> {
    const { image } = this.pinned(channel);
    const pod = buildManagedRunnerPod(this.identity(mapping), mapping.pvcUid!, sizedProfile(this.profile, mapping), {
      vmShape: mapping.vmShape, volumeInitializedAt: mapping.volumeInitializedAt,
      omitVolumeInit: shouldOmitVolumeInit(mapping),
      image,
    });
    return instanceOf(await this.createOrReadBack(this.kube.pods, pod), isManagedVmPod(pod) ? podImages(pod)[0] : image);
  }

  /** A Pod under the fixed name that is not this generation's template. (One that replaced the
   *  recorded Pod UID is the single-writer gate's: the manager fences before it asks.) */
  instanceProblem(instance: KubeInstance, mapping: ManagedRunner): string | null {
    return podIdentityProblem(instance.pod, this.identity(mapping), mapping.pvcUid!);
  }

  /**
   * Released by UID: a successor under the same name is never deleted. Then the stop-report finalizer
   * comes off that same Pod — its stop is recorded, which is all it waited for — and the object goes
   * once its kubelet is done with it, as one without the finalizer would.
   */
  async removeInstance(mapping: ManagedRunner): Promise<void> {
    const name = managedPodName(mapping.runnerId);
    await this.kube.pods.delete(name, { uid: mapping.podUid! });
    await this.releaseStopReport(name, mapping.podUid!);
  }

  /**
   * Asks the recorded Pod to stop, for the owner's Update Now, or because it never ran and never can: deleted by UID — a successor under the same name is
   * never touched — with the grace every managed Pod is made with, never a shorter one. The kubelet sends the runner
   * SIGTERM, and its ordinary shutdown stops its turns, which stay resumable; past the grace it is killed. The
   * stop-report finalizer keeps the deleted Pod, so the kubelet's terminal report of it stays to be read
   * (`readInstance`), and only that report is the stop proof: asking is none. Asked again on every pass until then,
   * which changes nothing on a Pod already being deleted.
   */
  async stopInstance(mapping: ManagedRunner): Promise<void> {
    await this.kube.pods.delete(managedPodName(mapping.runnerId), { uid: mapping.podUid!, gracePeriodSeconds: MANAGED_POD_TERMINATION_GRACE_SECONDS });
  }

  stopReportAbandoned(instance: KubeInstance, now: Date): boolean {
    return stopReportAbandoned(instance.pod, now);
  }

  // ── stop proof ─────────────────────────────────────────────────────────────────────────────

  observedStop(predecessor: ManagedRunnerPredecessor, instance: KubeInstance, now: Date): ObservedStopProof {
    return { ...observedStop(predecessor, instance.pod, now), ...(instance.vmShape ? { directAttached: true as const } : {}) };
  }

  async readFencingReceipt(
    mapping: ManagedRunner,
    predecessor: ManagedRunnerPredecessor,
    backing: KubeBacking | null,
    now: Date,
  ): Promise<ManagedFencingReceipt | null> {
    const configMap = await this.kube.configMaps.get(managedFencingReceiptName(mapping.runnerId));
    if (!configMap) return null;
    const storage = this.directAttached(mapping) ? await this.storageDaemon(predecessor, backing) : undefined;
    return { source: configMap.metadata.name, verdict: readFencingReceipt(configMap, predecessor, backing?.pv ?? null, now, storage) };
  }

  failure(error: unknown): ManagedRunnerBackendFailure | null {
    if (error instanceof KubeUnreachableError) return { retryable: true, unreachable: true };
    if (isRetryableKubeError(error)) return { retryable: true };
    if (!(error instanceof KubeApiError)) return null;
    const log = `Kubernetes answered ${error.status} ${error.reason}: ${error.message}`;
    // A namespace ResourceQuota refused the create — its admission answers 403 with "exceeded quota:
    // <quota>, requested: …, used: …, limited: …" — and nothing was made. Not a permission: room lets
    // the same create through.
    const quota = error.status === 403 ? /exceeded quota: .*/.exec(error.message) : null;
    if (quota) return { retryable: false, waitForRoom: true, code: 'KUBERNETES_QUOTA_EXCEEDED', detail: quota[0], log };
    // An admission webhook refused the object — this server's own single-Pod guard ("orbit-cloud-runner-admission:
    // <code>: …") or any other — and the API server answers that 403 too. The manager's permissions were fine:
    // the webhook's own words are the operator's detail.
    const admission = error.status === 403 ? /admission webhook ".*/.exec(error.message) : null;
    if (admission) return { retryable: false, code: 'KUBERNETES_ADMISSION_REFUSED', detail: admission[0].slice(0, DETAIL_MAX), log };
    // The cluster's own words go into the stored detail too: the log line is gone with its container.
    return {
      retryable: false,
      code: error.status === 401 || error.status === 403 ? 'KUBERNETES_FORBIDDEN' : 'KUBERNETES_REJECTED',
      detail: `${`HTTP ${error.status} ${error.reason}`.trim()}: ${error.message}`.slice(0, DETAIL_MAX),
      log,
    };
  }

  // ── helpers ────────────────────────────────────────────────────────────────────────────────

  /**
   * The stop-report finalizer off the Pod `name` with the UID `uid`, if it is still on it. The patch
   * tests the UID and the finalizer it removes, so it changes nothing on a successor, or on a Pod
   * whose finalizers moved since the read; such a Pod is read again on the manager's next pass.
   */
  private async releaseStopReport(name: string, uid: string): Promise<void> {
    const pod = await this.kube.pods.get(name);
    if (!pod || pod.metadata.uid !== uid) return;
    const at = (pod.metadata.finalizers ?? []).indexOf(MANAGED_STOP_REPORT_FINALIZER);
    if (at < 0) return;
    try {
      await this.kube.pods.patch(name, [
        { op: 'test', path: '/metadata/uid', value: uid },
        { op: 'test', path: `/metadata/finalizers/${at}`, value: MANAGED_STOP_REPORT_FINALIZER },
        { op: 'remove', path: `/metadata/finalizers/${at}` },
      ]);
    } catch (error) {
      // A test that did not hold (409 or 422): the Pod changed between the read and the patch.
      if (error instanceof KubeApiError && (error.status === 409 || error.status === 422)) {
        throw new KubeAmbiguousError(`the stop-report finalizer of Pod ${uid} was not removed: the Pod changed meanwhile (${error.message})`);
      }
      // Gone meanwhile: nothing to release.
      if (error instanceof KubeApiError && error.status === 404) return;
      throw error;
    }
  }

  /**
   * The image `channel`'s Pods are made from, with its source commit and release: the profile's `runner.stableImage`
   * for `stable` where it pins one, its `runner.image` otherwise (docs/runner-beta-updates-design.md §3).
   */
  private pinned(channel: ManagedImageChannel = 'latest'): { image: string; revision?: string; version?: string } {
    const runner = this.profile.runner;
    return channel === 'stable' && runner.stableImage
      ? { image: runner.stableImage, revision: runner.stableImageRevision, version: runner.stableImageVersion }
      : { image: runner.image, revision: runner.imageRevision, version: runner.imageVersion };
  }

  /** What every builder and check needs to know about the mapping. */
  private identity(mapping: ManagedRunner): ManagedRunnerIdentity {
    return { ownerId: mapping.ownerId, runnerId: mapping.runnerId, generation: mapping.generation, namespace: mapping.namespace };
  }

  /**
   * Create `object`; whatever the answer, a failure is followed by a read of the same name. An
   * object found there is returned for the caller's identity check — a timed-out create that did
   * commit is adopted, never created twice — and only when nothing is there is the error passed on.
   */
  private async createOrReadBack<T extends PersistentVolumeClaim | Secret | Pod>(
    resource: { create(object: T): Promise<T>; get(name: string): Promise<T | null> },
    object: T,
  ): Promise<T> {
    try {
      return await resource.create(object);
    } catch (error) {
      const found = await resource.get(object.metadata.name);
      if (found) return found;
      throw error;
    }
  }
}
