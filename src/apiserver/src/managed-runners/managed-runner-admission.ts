import type { ManagedRunnerManagementState, ManagedSandboxKind, ManagedSandboxState, ManagedServiceState, ManagedVolumePoolState } from '@prisma/client';

import type { PersistentVolume, PersistentVolumeClaim, Pod } from './kube-client';
import { selectsVm, type ManagedRunnerProfile, type ManagedRunnerSandboxProfile, type ManagedRunnerServicesProfile } from './managed-runner-profile';
import {
  BLK_CSI_DRIVER,
  buildManagedVmPod,
  DRIVE_CSI_DRIVER,
  DRIVE_MOUNT,
  GENERATION_ANNOTATION,
  INIT_VOLUME_CAPABILITIES,
  LEGACY_DRIVE_MOUNTS,
  OWNER_ANNOTATION,
  PVC_UID_ANNOTATION,
  RUNNER_ANNOTATION,
  TMP_SUBPATH,
  managedPodName,
  managedPvcName,
  managedSecretName,
  reservedClaimRef,
  runnerIdOfManagedPvc,
  volumePoolClaimName,
  volumePoolIdOfClaim,
  volumePoolInitPodName,
} from './managed-runner-resources';
import {
  buildSandboxCanaryPod, buildAndroidCanaryPod, buildAndroidSandboxRunPod,
  buildSandboxRunPod, buildWindowsCanaryPod, buildWindowsSandboxRunPod,
  buildSandboxUnpackPod,
  sandboxPodDifference,
  sandboxPodOfName,
  sandboxPvcName,
  type SandboxPodRow,
} from './managed-sandbox-pods';
import { sizedProfile } from './managed-runner-size';
import {
  SERVICE_CONFIGURE_COMMAND,
  SERVICE_STATUS_COMMAND,
  SERVICE_COPY_CONTAINER,
  serviceImportCommand,
  buildServiceCopyPod,
  SERVICE_RUN_CONTAINER,
  buildServiceExposePolicy,
  buildServiceRunPod,
  buildServiceUnpackPod,
  isValidServiceLogsCommand,
  serviceOfExposePolicy,
  servicePodOfName,
  buildServiceBackupPod,
  SERVICE_BACKUP_COMMAND,
  SERVICE_LOG_COLLECT_COMMAND,
  isServicePvcName,
  type ServicePodKind,
  type ServicePodRow,
} from './managed-service-pods';
import { policyDifference, type PolicyAdmissionRequest } from './sandbox-mount-direct';
import { buildExposePolicy, sandboxOfExposePolicy } from './sandbox-preview';
import type { ServiceVolume } from './service-components';
import { windowsProfiles } from './windows-sandbox-profile';

/**
 * The single-Pod admission guard (docs/managed-runner-design.md, "Single Pod and single writer
 * protection"): which Pod may use a managed runner's data volume. The optional environment installs
 * it as a validating admission webhook with `failurePolicy: Fail`
 * (deploy/managed-runner/admission/pod-admission-webhook.template.json), served by the Orbit
 * apiserver at POST /api/managed-runner/admission (managed-runner-admission.controller.ts).
 *
 * Why a webhook and not a ValidatingAdmissionPolicy: the authority is the database. The mapping
 * owns the PVC, and the generation the manager reserved — under the mapping row's compare-and-set,
 * with the one create it is about to send recorded as a pending CREATE_POD operation — is a row in
 * PostgreSQL. A policy's CEL sees only the request and a params object, so it would need a copy of
 * that reservation kept in the cluster, a second source of truth that can lag or move backwards.
 * Here the decision reads the row itself, and when Orbit, its database or the network is
 * unavailable the API server's `failurePolicy: Fail` refuses the Pod: closed, not open.
 *
 * Every Pod create or update in the managed namespace comes here, whatever its labels, its node,
 * its controller (a Job's Pods are created by the Job controller) or its mounts (read-only and init
 * containers included). A Pod that refers to no managed claim is not this guard's business. One that
 * refers to a managed claim — by a `mr-data-<uuid>` name, or one a mapping records — is admitted on
 * CREATE only if all of this holds:
 *
 *   - a mapping owns the claim (resolved from the database, never from the Pod's own labels);
 *   - the request comes from the manager's Kubernetes identity;
 *   - the Pod has the mapping's fixed name `mr-<runner uuid>`, and refers to that one claim;
 *   - its owner, runner, PVC UID and generation annotations are the mapping's, and that generation
 *     is reserved: the mapping is STARTING with no Pod recorded and a CREATE_POD pending;
 *   - its `orbit.dev/runner-id` label, when it has one, is the mapping's runner too;
 *   - every container runs one image, the profile's `runner.image`, its `runner.previousImage` or its
 *     `runner.stableImage` (never some of each: a deploy leaves apiservers pinning either of the first two, and an
 *     account without Beta updates has its Pods made from the third), it has no ephemeral containers, and its
 *     volumes are only that claim, emptyDirs, its own bootstrap Secret and at most one Drive
 *     volume — no host namespaces, host paths or privileged containers. The drive volume
 *     (docs/drive-technical-design.md §6.1, B13) is a `csi` volume of `drive.orbit.dev`
 *     whose attributes are exactly `{ runnerId }` of this mapping, mounted only by the `runner`
 *     container, only at /run/orbit-drive, only with HostToContainer, writable. While Pods of the
 *     older drivers drain, `documents.orbit.dev` mounted at /run/orbit-documents and
 *     `files.orbit.dev` mounted at /run/orbit-files are accepted the same way (each driver only at
 *     its own path). Outside this namespace the cluster-wide policy `orbit-drive-driver` refuses the
 *     driver (deploy/managed-runner/drive-csi/admission-policy.yaml), and the plugin checks the
 *     namespace too.
 *
 * A pool volume's claim (`mr-pool-<uuid>`, docs/managed-runner-volume-pool.md) is managed too, before any user has
 * it: only the manager may create a Pod that uses it, only under the name `mr-pool-init-<uuid>` of the same row, only
 * while that row is being prepared and not yet initialized, and only as the init Pod (`decideVolumePoolPod`): the
 * runner image's `init-volume` alone, on that claim alone, with no token, Secret, environment or runner label. No Pod
 * uses a pool claim beside a runner's claim. The pool's two other writes, a claim delete and a PV's claimRef, are
 * reviewed by the guard's second configuration (`decideVolumePoolClaimDelete`, `decideVolumePoolPvUpdate`).
 *
 * Concurrent creates under the fixed name are left to the API server, which stores one object per
 * name; a create under any other name, or by anyone else, or for a generation that is not reserved,
 * is refused — on the same node or another, with or without labels. An UPDATE may not change the
 * Pod's volumes, images or identity annotations, nor its `orbit.dev/runner-id` label, and no ephemeral
 * container may be added.
 *
 * That label is how a mount's peer policy (sandbox-mount-direct.ts) lets one runner's Pod reach its
 * sandbox, so it is a managed runner Pod's alone: a Pod of this namespace that refers to no managed
 * claim is refused it, on create and on an update that sets or changes it.
 *
 * Not an exclusive lock on the disk: a ReadWriteOnce claim lets two Pods on one node share it, and
 * RBD exclusive-lock passes between clients. This guard, the generation-bound runner credential and
 * the stop or fencing proof the manager needs before another generation (managed-runner-manager.ts)
 * are the protection together; none of them alone is.
 */

/** Every refusal message starts with this, so the manager's dry-run probe can recognise the guard. */
export const MANAGED_ADMISSION_DENIAL_MARKER = 'orbit-cloud-runner-admission';
/** The marker an apiserver from before the rename starts its refusals with, while one may still answer the webhook. */
export const LEGACY_MANAGED_ADMISSION_DENIAL_MARKER = 'orbit-managed-runner-admission';

/** The parts of an AdmissionReview v1 request the decision reads. */
export interface PodAdmissionRequest {
  uid: string;
  kind?: { group?: string; version?: string; kind?: string };
  resource?: { group?: string; version?: string; resource?: string };
  subResource?: string;
  operation: string;
  namespace?: string;
  name?: string;
  userInfo?: { username?: string };
  object?: Pod | null;
  oldObject?: Pod | null;
  dryRun?: boolean;
}

/** What the decision needs of the mapping that owns a claim. */
export interface PodAdmissionMapping {
  ownerId: string;
  runnerId: string;
  generation: number;
  pvcName: string;
  pvcUid: string | null;
  podUid: string | null;
  managementState: ManagedRunnerManagementState;
  resourceOperationKind: string | null;
  resourceOperationState: string | null;
  vmShape?: boolean;
  volumeInitializedAt?: Date | null;
  sizeCpuMillis?: number | null;
  sizeMemoryMiB?: number | null;
}

/** The profile's side: where managed Pods live, who creates them, and what they run. */
export interface PodAdmissionPolicy {
  namespace: string;
  managerUsername: string;
  image: string;
  previousImage?: string;
  /** The newest stable release's image, which an account without Beta updates has its Pods made from. */
  stableImage?: string;
  profile?: ManagedRunnerProfile;
}

export type PodAdmissionDecision =
  | { allowed: true; reason: 'NOT_MANAGED' | 'AUTHORIZED' | 'UNCHANGED' }
  | { allowed: false; code: string; message: string };

const deny = (code: string, message: string): PodAdmissionDecision => ({ allowed: false, code, message });

type PodVolume = NonNullable<Pod['spec']['volumes']>[number];

function volumesOf(pod: Pod | null | undefined): PodVolume[] {
  return Array.isArray(pod?.spec?.volumes) ? pod!.spec.volumes! : [];
}

function containersOf(pod: Pod | null | undefined, key: 'initContainers' | 'containers' | 'ephemeralContainers'): Array<Record<string, unknown>> {
  const list = pod?.spec?.[key];
  return Array.isArray(list) ? (list as Array<Record<string, unknown>>) : [];
}

/**
 * Every claim name a Pod refers to: its persistentVolumeClaim volumes, and the claim each generic
 * ephemeral volume would create (`<pod name>-<volume name>`), which could otherwise be made to
 * collide with a managed claim's name.
 */
export function claimNamesOf(pod: Pod | null | undefined): string[] {
  const names = new Set<string>();
  for (const volume of volumesOf(pod)) {
    if (volume.persistentVolumeClaim?.claimName) names.add(volume.persistentVolumeClaim.claimName);
    if (volume.ephemeral && pod?.metadata?.name) names.add(`${pod.metadata.name}-${volume.name}`);
  }
  return [...names];
}

function blockVolumes(pod: Pod | null | undefined): PodVolume[] {
  return volumesOf(pod).filter(v => (v.csi as { driver?: string } | undefined)?.driver === BLK_CSI_DRIVER);
}

function blockClaim(volume: PodVolume): string | null {
  const runner = (volume.csi as { volumeAttributes?: { runner?: string } }).volumeAttributes?.runner;
  const claim = `mr-data-${runner}`;
  return runnerIdOfManagedPvc(claim) === runner ? claim : null;
}

/** The lookup key comes from the block driver's runner attribute, never a Pod label. */
export function runnerAdmissionClaims(request: PodAdmissionRequest): string[] {
  const pods = [request.object, request.oldObject];
  return [...new Set(pods.flatMap(pod => [
    ...claimNamesOf(pod),
    ...blockVolumes(pod).flatMap(v => { const claim = blockClaim(v); return claim ? [claim] : []; }),
  ]))];
}

/** The claims of a request that look managed by name; the caller adds what a mapping records. */
export function managedLookingClaims(request: PodAdmissionRequest): string[] {
  const names = new Set([...claimNamesOf(request.object), ...claimNamesOf(request.oldObject)]);
  return [...names].filter((name) => runnerIdOfManagedPvc(name) !== null);
}

/** The pool rows (by id) the claims of a request name: a pool volume's own claims, `mr-pool-<uuid>`. */
export function volumePoolIdsOf(request: PodAdmissionRequest): string[] {
  const names = new Set([...claimNamesOf(request.object), ...claimNamesOf(request.oldObject)]);
  return [...names].flatMap((name) => {
    const id = volumePoolIdOfClaim(name);
    return id ? [id] : [];
  });
}

const ORBIT_ANNOTATIONS = [OWNER_ANNOTATION, RUNNER_ANNOTATION, GENERATION_ANNOTATION, PVC_UID_ANNOTATION];

/** Every image a Pod's init containers and containers name, in order. */
export function podImages(pod: Pod | null | undefined): string[] {
  return [...containersOf(pod, 'initContainers'), ...containersOf(pod, 'containers')].map((c) => String(c.image ?? ''));
}

/** Where each driver the guard accepts is mounted: the Drive driver, and the older ones while their Pods drain. */
const DRIVE_MOUNT_OF_DRIVER: Readonly<Record<string, string>> = {
  [DRIVE_CSI_DRIVER]: DRIVE_MOUNT,
  ...LEGACY_DRIVE_MOUNTS,
};

/** The mount path of this mapping's drive if `volume` is it (the one CSI volume, naming only its runner), else null. */
function driveVolumeMount(volume: PodVolume, mapping: PodAdmissionMapping): string | null {
  const csi = volume.csi as { driver?: unknown; volumeAttributes?: unknown; readOnly?: unknown; fsType?: unknown; nodePublishSecretRef?: unknown } | undefined;
  if (!csi || typeof csi !== 'object' || typeof csi.driver !== 'string' || !Object.hasOwn(DRIVE_MOUNT_OF_DRIVER, csi.driver)) return null;
  if (Object.keys(csi).some((key) => key !== 'driver' && key !== 'volumeAttributes')) return null;
  const attributes = csi.volumeAttributes as Record<string, unknown> | undefined;
  return !!attributes && typeof attributes === 'object'
    && Object.keys(attributes).length === 1 && attributes.runnerId === mapping.runnerId
    ? DRIVE_MOUNT_OF_DRIVER[csi.driver] : null;
}


/** Why the drive volume `name` is mounted somewhere it may not be, or null: only the runner, at its driver's path, as a slave. */
function driveMountProblem(pod: Pod, name: string, mountPath: string): string | null {
  for (const key of ['initContainers', 'containers'] as const) {
    for (const container of containersOf(pod, key)) {
      const mounts = Array.isArray(container.volumeMounts) ? (container.volumeMounts as Array<Record<string, unknown>>) : [];
      for (const mount of mounts.filter((m) => m.name === name)) {
        if (key !== 'containers' || container.name !== 'runner') return `the drive is mounted in ${JSON.stringify(container.name)}, not only the runner`;
        const extra = Object.keys(mount).filter((k) => !['name', 'mountPath', 'mountPropagation', 'readOnly'].includes(k));
        if (extra.length > 0) return `the drive mount sets ${extra.join(', ')}`;
        if (mount.mountPath !== mountPath) return `the drive is mounted at ${JSON.stringify(mount.mountPath)}, not ${mountPath}`;
        if (mount.mountPropagation !== 'HostToContainer') return 'the drive is not mounted with HostToContainer propagation';
        if (mount.readOnly === true) return 'the drive is mounted read-only';
      }
    }
  }
  return null;
}

/** Why the Pod is not the manager's runner template, or null when it is. */
function templateProblem(pod: Pod, mapping: PodAdmissionMapping, policy: PodAdmissionPolicy): string | null {
  const spec = pod.spec as Record<string, unknown>;
  if (spec.hostNetwork === true || spec.hostPID === true || spec.hostIPC === true) return 'it uses a host namespace';
  if (spec.automountServiceAccountToken !== false) return 'it mounts a service account token';
  if (containersOf(pod, 'ephemeralContainers').length > 0) return 'it has ephemeral containers';
  const all = [...containersOf(pod, 'initContainers'), ...containersOf(pod, 'containers')];
  const image = all[0]?.image;
  const pinned = [policy.image, policy.previousImage, policy.stableImage].filter((pin): pin is string => !!pin);
  if (typeof image !== 'string' || !pinned.includes(image) || all.some((c) => c.image !== image)) {
    return 'a container does not run the pinned runner image';
  }
  if (all.some((c) => (c.securityContext as Record<string, unknown> | undefined)?.privileged === true)) return 'a container is privileged';
  let drive: { name: string; mountPath: string } | null = null;
  for (const volume of volumesOf(pod)) {
    const kinds = Object.keys(volume).filter((key) => key !== 'name');
    const kind = kinds.length === 1 ? kinds[0] : null;
    if (kind === 'persistentVolumeClaim' && volume.persistentVolumeClaim?.claimName === mapping.pvcName) continue;
    if (kind === 'emptyDir') continue;
    if (kind === 'secret' && (volume.secret as { secretName?: unknown } | undefined)?.secretName === managedSecretName(mapping.runnerId)) continue;
    const driveMount: string | null = kind === 'csi' && !drive ? driveVolumeMount(volume, mapping) : null;
    if (driveMount) {
      drive = { name: volume.name, mountPath: driveMount };
      continue;
    }
    return `volume ${JSON.stringify(volume.name)} is not one a managed runner Pod may have`;
  }
  return drive === null ? null : driveMountProblem(pod, drive.name, drive.mountPath);
}

/** The label a mount's peer policy selects a runner's Pod by, when the Pod carries it. */
function runnerLabelOf(pod: Pod | null | undefined): string | undefined {
  return pod?.metadata?.labels?.[RUNNER_ANNOTATION];
}

/** Same identity, same volumes, same images, before and after an update. */
function identityChanged(before: Pod, after: Pod): string | null {
  if (before.metadata?.name !== after.metadata?.name) return 'its name';
  for (const key of ORBIT_ANNOTATIONS) {
    if (before.metadata?.annotations?.[key] !== after.metadata?.annotations?.[key]) return `annotation ${key}`;
  }
  if (runnerLabelOf(before) !== runnerLabelOf(after)) return `label ${RUNNER_ANNOTATION}`;
  if (JSON.stringify(volumesOf(before)) !== JSON.stringify(volumesOf(after))) return 'its volumes';
  if (JSON.stringify(podImages(before)) !== JSON.stringify(podImages(after))) return 'its images';
  if (containersOf(after, 'ephemeralContainers').length > containersOf(before, 'ephemeralContainers').length) return 'its ephemeral containers';
  return null;
}

/**
 * The decision for one request. `mappings` holds, for each managed-looking claim and each claim a
 * mapping records, the mapping that owns it — null where none does.
 */
export function decidePodAdmission(
  request: PodAdmissionRequest,
  mappings: ReadonlyMap<string, PodAdmissionMapping | null>,
  policy: PodAdmissionPolicy,
  pool: ReadonlyMap<string, VolumePoolAdmissionRow | null> = new Map(),
): PodAdmissionDecision {
  if (request.resource?.resource !== undefined && request.resource.resource !== 'pods') {
    return deny('UNEXPECTED_RESOURCE', `this guard reviews Pods, not ${request.resource.resource}`);
  }
  // Claims resolve inside their own namespace: another namespace's Pod cannot name these volumes.
  if (request.namespace !== policy.namespace) return { allowed: true, reason: 'NOT_MANAGED' };
  const block = [request.object, request.oldObject].some(pod => blockVolumes(pod).length > 0);
  for (const pod of [request.object, request.oldObject]) {
    const volumes = blockVolumes(pod);
    if (volumes.length && (volumes.length !== 1 || claimNamesOf(pod).length)) {
      return deny('MULTIPLE_MANAGED_CLAIMS', 'a Pod may use at most one managed runner volume');
    }
    if (volumes.some(v => !blockClaim(v))) return deny('UNMAPPED_MANAGED_CLAIM', 'the block volume names no canonical runner');
  }
  const claims = runnerAdmissionClaims(request);
  const managed = claims.filter((name) => runnerIdOfManagedPvc(name) !== null || mappings.get(name));
  const pooled = claims.filter((name) => volumePoolIdOfClaim(name) !== null);
  if (pooled.length > 0) {
    if (managed.length + pooled.length > 1) return deny('MULTIPLE_MANAGED_CLAIMS', 'a Pod may use at most one managed runner volume');
    const id = volumePoolIdOfClaim(pooled[0])!;
    return decideVolumePoolPod(request, id, pool.get(id) ?? null, policy);
  }
  if (managed.length === 0) {
    const label = runnerLabelOf(request.object);
    if (label !== undefined && (request.operation === 'CREATE' || label !== runnerLabelOf(request.oldObject))) {
      return deny('RUNNER_LABEL_NOT_MANAGED', `only a managed runner's Pod carries the ${RUNNER_ANNOTATION} label`);
    }
    return { allowed: true, reason: 'NOT_MANAGED' };
  }
  if (managed.length > 1) return deny('MULTIPLE_MANAGED_CLAIMS', 'a Pod may use at most one managed runner volume');
  const mapping = mappings.get(managed[0]) ?? null;
  if (!mapping) return deny('UNMAPPED_MANAGED_CLAIM', `no managed runner owns claim ${managed[0]}`);

  if (request.operation === 'UPDATE') {
    const before = request.oldObject;
    const after = request.object;
    if (!before || !after) return deny('MALFORMED_REQUEST', 'an update needs the Pod before and after');
    if (request.subResource === 'ephemeralcontainers' && containersOf(after, 'ephemeralContainers').length > 0) {
      return deny('EPHEMERAL_CONTAINER', 'no container may be added to a managed runner Pod');
    }
    if (block && (request.subResource === 'resize' || canonicalJson(before.spec) !== canonicalJson(after.spec)
        || canonicalJson(before.metadata.labels) !== canonicalJson(after.metadata.labels)
        || canonicalJson(before.metadata.annotations) !== canonicalJson(after.metadata.annotations)
        || canonicalJson(before.metadata.ownerReferences) !== canonicalJson(after.metadata.ownerReferences))) {
      return deny('IMMUTABLE_IDENTITY', 'an update may not change the VM Pod shape');
    }
    const changed = identityChanged(before, after);
    return changed ? deny('IMMUTABLE_IDENTITY', `an update may not change ${changed}`) : { allowed: true, reason: 'UNCHANGED' };
  }
  if (request.operation !== 'CREATE' || request.subResource) {
    return deny('UNEXPECTED_OPERATION', `${request.operation}${request.subResource ? ` ${request.subResource}` : ''} on a Pod using a managed runner volume`);
  }

  const pod = request.object;
  if (!pod?.metadata) return deny('MALFORMED_REQUEST', 'a create needs the Pod');
  if (request.userInfo?.username !== policy.managerUsername) {
    return deny('NOT_THE_MANAGER', 'only the managed runner manager may create a Pod that uses a managed runner volume');
  }
  // The name a create carries; the API server fills it in for generateName only after mutation.
  const name = pod.metadata.name ?? request.name;
  if (name !== managedPodName(mapping.runnerId)) {
    return deny('NOT_THE_FIXED_NAME', `the one Pod of this volume is ${managedPodName(mapping.runnerId)}`);
  }
  const said = pod.metadata.annotations ?? {};
  if (said[OWNER_ANNOTATION] !== mapping.ownerId || said[RUNNER_ANNOTATION] !== mapping.runnerId) {
    return deny('NOT_THE_OWNER', 'the Pod does not name the owner and runner of this volume');
  }
  const label = runnerLabelOf(pod);
  if (label !== undefined && label !== mapping.runnerId) {
    return deny('NOT_THE_OWNER', `the Pod's ${RUNNER_ANNOTATION} label names another runner than this volume's`);
  }
  if (!mapping.pvcUid || said[PVC_UID_ANNOTATION] !== mapping.pvcUid) {
    return deny('NOT_THE_VOLUME', 'the Pod was not authorized for this volume');
  }
  if (said[GENERATION_ANNOTATION] !== String(mapping.generation)) {
    return deny('NOT_THE_RESERVED_GENERATION', `the reserved generation is ${mapping.generation}`);
  }
  const reserved = mapping.managementState === 'STARTING'
    && mapping.podUid === null
    && mapping.resourceOperationKind === 'CREATE_POD'
    && mapping.resourceOperationState === 'PENDING';
  if (!reserved) {
    return deny('NOT_RESERVED', `generation ${mapping.generation} has no Pod creation reserved (${mapping.managementState})`);
  }
  const selected = !!policy.profile && selectsVm(policy.profile, mapping);
  if (block !== selected) return deny('NOT_THE_TEMPLATE', 'the Pod shape differs from the mapping selection');
  const problem = selected ? vmTemplateProblem(pod, mapping, policy.profile!) : templateProblem(pod, mapping, policy);
  if (problem) return deny('NOT_THE_TEMPLATE', `the Pod is not the managed runner template: ${problem}`);
  return { allowed: true, reason: 'AUTHORIZED' };
}

/** Compare the complete VM shape, allowing only Kubernetes' known defaulting. */
function vmTemplateProblem(pod: Pod, mapping: PodAdmissionMapping, profile: ManagedRunnerProfile): string | null {
  const expected = buildManagedVmPod(
    { ownerId: mapping.ownerId, runnerId: mapping.runnerId, generation: mapping.generation, namespace: profile.kubernetes.namespace },
    mapping.pvcUid!, sizedProfile(profile, { sizeCpuMillis: mapping.sizeCpuMillis ?? null, sizeMemoryMiB: mapping.sizeMemoryMiB ?? null }),
    mapping.volumeInitializedAt == null,
  );
  const annotations = { ...pod.metadata.annotations };
  if (annotations['container.apparmor.security.beta.kubernetes.io/net'] === 'localhost/orbit-win-passt') {
    delete annotations['container.apparmor.security.beta.kubernetes.io/net'];
  }
  if (canonicalJson(annotations) !== canonicalJson(expected.metadata.annotations)
      || canonicalJson(pod.metadata.labels) !== canonicalJson(expected.metadata.labels)
      || canonicalJson(pod.metadata.finalizers) !== canonicalJson(expected.metadata.finalizers)
      || (pod.metadata.ownerReferences ?? []).length) return 'its metadata differs from the VM shape';
  const spec = structuredClone(pod.spec) as Record<string, any>;
  const defaults: Record<string, unknown> = {
    schedulerName: 'default-scheduler', serviceAccountName: 'default', serviceAccount: 'default',
    priority: 0, preemptionPolicy: 'PreemptLowerPriority', hostNetwork: false, hostPID: false, hostIPC: false,
  };
  for (const [key, value] of Object.entries(defaults)) if (spec[key] === value) delete spec[key];
  // DefaultTolerationSeconds appends only these two tolerations, without changing the selected node.
  const addedTolerations = ['not-ready', 'unreachable'].map(node => ({
    key: `node.kubernetes.io/${node}`, operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300,
  }));
  if (Array.isArray(spec.tolerations)) {
    const supplied = expected.spec.tolerations as unknown[];
    if (canonicalJson(spec.tolerations) === canonicalJson([...supplied, ...addedTolerations])) spec.tolerations = supplied;
  } else if ((expected.spec.tolerations as unknown[]).length === 0) spec.tolerations = [];
  for (const container of [...(spec.initContainers ?? []), ...(spec.containers ?? [])]) {
    if (container.terminationMessagePath === '/dev/termination-log') delete container.terminationMessagePath;
    if (container.terminationMessagePolicy === 'File') delete container.terminationMessagePolicy;
    for (const env of container.env ?? []) {
      if (env.valueFrom?.fieldRef?.apiVersion === 'v1') delete env.valueFrom.fieldRef.apiVersion;
    }
  }
  return canonicalJson(spec) === canonicalJson(expected.spec) ? null : 'its spec differs from the VM shape';
}

/** The AdmissionReview v1 answer to `request`. */
export function admissionReviewResponse(uid: string, decision: PodAdmissionDecision) {
  return {
    apiVersion: 'admission.k8s.io/v1',
    kind: 'AdmissionReview',
    response: decision.allowed
      ? { uid, allowed: true }
      : {
        uid,
        allowed: false,
        status: { code: 403, reason: 'Forbidden', message: `${MANAGED_ADMISSION_DENIAL_MARKER}: ${decision.code}: ${decision.message}` },
      },
  };
}

// ---- the pool of blank volumes (docs/managed-runner-volume-pool.md) ---------------------------------------------

/** What the pool decisions read of the `managed_volume_pool` row a name or a PV points at, from the database. */
export interface VolumePoolAdmissionRow {
  id: string;
  state: ManagedVolumePoolState;
  claimUid: string | null;
  pvName: string | null;
  pvUid: string | null;
  initializedAt: Date | null;
  runnerId: string | null;
}

/** The parts of an AdmissionReview v1 request for a claim delete or a PV update that the pool decisions read. */
export interface VolumeAdmissionRequest {
  uid: string;
  resource?: { group?: string; version?: string; resource?: string };
  subResource?: string;
  operation: string;
  namespace?: string;
  name?: string;
  userInfo?: { username?: string };
  object?: PersistentVolumeClaim | PersistentVolume | null;
  oldObject?: PersistentVolumeClaim | PersistentVolume | null;
  dryRun?: boolean;
}

/**
 * Why `pod` is not a pool volume's init Pod (`buildVolumePoolInitPod`), or null when it is: what makes it safe is read
 * here, field by field, rather than compared whole, so the API server's own defaults (its DNS policy, its scheduler,
 * its quantities' canonical spelling) never make the manager's own Pod a stranger.
 */
function volumePoolPodProblem(pod: Pod, poolId: string, policy: PodAdmissionPolicy): string | null {
  const spec = pod.spec as Record<string, unknown>;
  if (spec.hostNetwork === true || spec.hostPID === true || spec.hostIPC === true || spec.hostUsers === true) return 'it uses a host namespace';
  if (spec.automountServiceAccountToken !== false) return 'it mounts a service account token';
  if (containersOf(pod, 'ephemeralContainers').length > 0) return 'it has ephemeral containers';
  if (containersOf(pod, 'initContainers').length > 0) return 'it has init containers';
  const containers = containersOf(pod, 'containers');
  if (containers.length !== 1) return 'it does not have exactly one container';
  const [container] = containers;
  const pinned = [policy.image, policy.previousImage].filter((pin): pin is string => !!pin);
  if (typeof container.image !== 'string' || !pinned.includes(container.image)) return 'its container does not run the pinned runner image';
  if (container.command !== undefined || JSON.stringify(container.args) !== JSON.stringify(['init-volume'])) return 'its container does not run init-volume alone';
  if (container.env !== undefined || container.envFrom !== undefined) return 'its container has an environment';
  const security = (container.securityContext ?? {}) as Record<string, any>;
  if (security.privileged === true) return 'its container is privileged';
  if (security.allowPrivilegeEscalation !== false) return 'its container may escalate privileges';
  const added: unknown[] = Array.isArray(security.capabilities?.add) ? security.capabilities.add : [];
  if (added.some((capability) => !INIT_VOLUME_CAPABILITIES.includes(String(capability)))) return 'its container adds a capability init-volume does not need';
  const volumes = volumesOf(pod);
  const claim = volumePoolClaimName(poolId);
  if (volumes.length !== 1 || Object.keys(volumes[0]).some((key) => key !== 'name' && key !== 'persistentVolumeClaim')
      || volumes[0].persistentVolumeClaim?.claimName !== claim || Object.keys(volumes[0].persistentVolumeClaim).some((key) => key !== 'claimName')) {
    return `its volumes are not ${claim} alone`;
  }
  const mounts = Array.isArray(container.volumeMounts) ? (container.volumeMounts as Array<Record<string, unknown>>) : [];
  const allowedMounts = new Set(['/home/orbit', `/tmp|${TMP_SUBPATH}`]);
  if (mounts.some((mount) => mount.name !== volumes[0].name || !allowedMounts.has(mount.subPath === undefined ? String(mount.mountPath) : `${String(mount.mountPath)}|${String(mount.subPath)}`)
      || Object.keys(mount).some((key) => !['name', 'mountPath', 'subPath'].includes(key)))) {
    return 'its container mounts the claim somewhere a runner\'s init does not';
  }
  if (runnerLabelOf(pod) !== undefined) return `it carries the ${RUNNER_ANNOTATION} label`;
  if (ORBIT_ANNOTATIONS.some((key) => pod.metadata?.annotations?.[key] !== undefined)) return 'it carries a runner\'s identity annotations';
  return null;
}

/**
 * A Pod that uses a pool volume's claim. Only the manager creates one, only `mr-pool-init-<id>` of the claim's own row,
 * only while that row is PREPARING with its claim recorded and its volume not yet initialized, and only as the init
 * Pod. An update may change none of its identity, volumes or images.
 */
function decideVolumePoolPod(request: PodAdmissionRequest, poolId: string, row: VolumePoolAdmissionRow | null, policy: PodAdmissionPolicy): PodAdmissionDecision {
  if (request.operation === 'UPDATE') {
    const before = request.oldObject;
    const after = request.object;
    if (!before || !after) return deny('MALFORMED_REQUEST', 'an update needs the Pod before and after');
    if (request.subResource === 'ephemeralcontainers' && containersOf(after, 'ephemeralContainers').length > 0) {
      return deny('EPHEMERAL_CONTAINER', 'no container may be added to a pool volume\'s init Pod');
    }
    const changed = identityChanged(before, after);
    return changed ? deny('IMMUTABLE_IDENTITY', `an update may not change ${changed}`) : { allowed: true, reason: 'UNCHANGED' };
  }
  if (request.operation !== 'CREATE' || request.subResource) {
    return deny('UNEXPECTED_OPERATION', `${request.operation}${request.subResource ? ` ${request.subResource}` : ''} on a Pod using a pool volume`);
  }
  const pod = request.object;
  if (!pod?.metadata) return deny('MALFORMED_REQUEST', 'a create needs the Pod');
  if (request.userInfo?.username !== policy.managerUsername) {
    return deny('NOT_THE_MANAGER', 'only the managed runner manager may create a Pod that uses a pool volume');
  }
  const name = pod.metadata.name ?? request.name;
  if (name !== volumePoolInitPodName(poolId)) return deny('NOT_THE_FIXED_NAME', `the one Pod of this pool volume is ${volumePoolInitPodName(poolId)}`);
  if (!row || row.id !== poolId) return deny('NO_SUCH_POOL_VOLUME', `no pool volume ${poolId} is being prepared`);
  if (row.state !== 'PREPARING' || row.claimUid === null || row.initializedAt !== null) {
    return deny('NOT_RESERVED', `pool volume ${poolId} is ${row.state}${row.initializedAt ? ', initialized' : ''}: its init Pod is created only while it is prepared`);
  }
  const problem = volumePoolPodProblem(pod, poolId, policy);
  return problem ? deny('NOT_THE_TEMPLATE', `the Pod is not a pool volume's init Pod: ${problem}`) : { allowed: true, reason: 'AUTHORIZED' };
}

/** What the decisions on a runner's own claim and PV read of the mapping that owns them. */
export interface DeletedMappingAdmissionRow {
  runnerId: string;
  managementState: ManagedRunnerManagementState;
  pvcUid: string | null;
  pvUid: string | null;
  podUid: string | null;
}

/** Only a mapping that is DELETING, with no Pod: its account is purged (managed-runner-manager.ts `deleteForClosedAccount`). */
const deletesItsVolume = (mapping: DeletedMappingAdmissionRow | null): mapping is DeletedMappingAdmissionRow =>
  mapping !== null && mapping.managementState === 'DELETING' && mapping.podUid === null;

/**
 * The manager's delete of a claim in the runners' namespace (the second configuration sends only the manager's, by its
 * `matchConditions`). It deletes a runner's data volume only while its mapping is DELETING, and only the claim the
 * mapping recorded; it deletes a pool volume's own claim only once that
 * volume is initialized and its init Pod done with it (the PV, retained, is what the pool keeps), or once the row has
 * FAILED, and only the claim the row recorded.
 */
export function decideVolumePoolClaimDelete(request: VolumeAdmissionRequest, row: VolumePoolAdmissionRow | null, policy: PodAdmissionPolicy, mapping: DeletedMappingAdmissionRow | null = null): PodAdmissionDecision {
  if (request.userInfo?.username !== policy.managerUsername || request.namespace !== policy.namespace) return { allowed: true, reason: 'NOT_MANAGED' };
  if (request.operation !== 'DELETE') return deny('UNEXPECTED_OPERATION', `the manager may not ${request.operation} a claim here`);
  const name = request.name ?? '';
  const runnerId = runnerIdOfManagedPvc(name);
  if (runnerId !== null) {
    const uid = request.oldObject?.metadata?.uid;
    return deletesItsVolume(mapping) && mapping.runnerId === runnerId && (mapping.pvcUid === null || uid === mapping.pvcUid)
      ? { allowed: true, reason: 'AUTHORIZED' }
      : deny('DATA_VOLUME', 'the manager deletes a runner\'s data volume claim only while its purged account\'s mapping is DELETING');
  }
  const poolId = volumePoolIdOfClaim(name);
  if (!poolId) return deny('NOT_A_POOL_CLAIM', `the manager deletes only a pool volume's own claim, not ${JSON.stringify(name)}`);
  if (!row || row.id !== poolId) return deny('NO_SUCH_POOL_VOLUME', `no pool volume ${poolId} holds this claim`);
  const uid = request.oldObject?.metadata?.uid;
  const released = row.state === 'PREPARING' && row.initializedAt !== null && row.claimUid !== null && uid === row.claimUid;
  const abandoned = row.state === 'FAILED' && (row.claimUid === null || uid === row.claimUid);
  return released || abandoned
    ? { allowed: true, reason: 'AUTHORIZED' }
    : deny('NOT_RELEASABLE', `pool volume ${poolId} is ${row.state}${row.initializedAt ? '' : ' and not initialized'}: the pool does not let go of this claim now`);
}

const sameShape = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The manager's update of a PV (the second configuration sends only the manager's). The one it may make: reserving a
 * CLAIMED pool volume's PV for the mapping that claimed it — the claimRef moved from the pool's own deleted claim to
 * `mr-data-<runner uuid>` of the row's runner in the runners' namespace, with no UID, and nothing else of the PV
 * changed. The one other: the reclaim policy of a DELETING mapping's recorded PV changed to Delete, and nothing else.
 * Any other PV, any other claim name, a claimRef already bound to a claim's UID, any other change: refused.
 * Without this, the cluster-scoped patch the pool needs could move any tenant's volume to another's claim.
 */
export function decideVolumePoolPvUpdate(request: VolumeAdmissionRequest, row: VolumePoolAdmissionRow | null, policy: PodAdmissionPolicy, mapping: DeletedMappingAdmissionRow | null = null): PodAdmissionDecision {
  if (request.userInfo?.username !== policy.managerUsername) return { allowed: true, reason: 'NOT_MANAGED' };
  if (request.operation !== 'UPDATE' || request.subResource) {
    return deny('UNEXPECTED_OPERATION', `the manager may not ${request.operation}${request.subResource ? ` ${request.subResource}` : ''} a PV`);
  }
  const before = request.oldObject as PersistentVolume | null | undefined;
  const after = request.object as PersistentVolume | null | undefined;
  if (!before?.metadata || !after?.metadata || !before.spec || !after.spec) return deny('MALFORMED_REQUEST', 'an update needs the PV before and after');
  const meta = (pv: PersistentVolume) => [pv.metadata.name, pv.metadata.uid, pv.metadata.labels, pv.metadata.annotations, pv.metadata.finalizers, pv.metadata.ownerReferences];
  if (deletesItsVolume(mapping)) {
    const { persistentVolumeReclaimPolicy: _was, ...kept } = before.spec;
    const { persistentVolumeReclaimPolicy: asked, ...left } = after.spec;
    return before.spec.claimRef?.namespace === policy.namespace && before.spec.claimRef.name === managedPvcName(mapping.runnerId)
      && (mapping.pvUid === null || mapping.pvUid === before.metadata.uid)
      && asked === 'Delete' && sameShape(kept, left) && sameShape(meta(before), meta(after))
      ? { allowed: true, reason: 'AUTHORIZED' }
      : deny('IMMUTABLE_IDENTITY', 'of a DELETING mapping\'s PV only the reclaim policy may change, to Delete');
  }
  if (!row || row.pvUid !== before.metadata.uid || row.pvName !== before.metadata.name) {
    return deny('NOT_A_POOL_VOLUME', `the manager changes only a claimed pool volume's PV, not ${before.metadata.name}`);
  }
  if (row.state !== 'CLAIMED' || !row.runnerId) return deny('NOT_CLAIMED', `pool volume ${row.id} is ${row.state}: its PV is reserved only once claimed`);
  const { claimRef: beforeRef, ...beforeRest } = before.spec;
  const { claimRef: afterRef, ...afterRest } = after.spec;
  if (!sameShape(beforeRest, afterRest) || !sameShape(meta(before), meta(after))) return deny('IMMUTABLE_IDENTITY', 'an update may change only the PV\'s claimRef');
  const reserved = reservedClaimRef(row.runnerId, policy.namespace);
  if (sameShape(beforeRef, afterRef)) return { allowed: true, reason: 'UNCHANGED' };
  if (beforeRef?.name !== volumePoolClaimName(row.id) || beforeRef?.namespace !== policy.namespace || !row.claimUid || beforeRef?.uid !== row.claimUid) {
    return deny('NOT_THE_POOL_CLAIM', `the PV is not held by pool volume ${row.id}'s own claim`);
  }
  if (!afterRef || Object.keys(afterRef).length !== Object.keys(reserved).length
      || Object.entries(reserved).some(([key, value]) => (afterRef as Record<string, unknown>)[key] !== value)) {
    return deny('NOT_THE_RESERVED_CLAIM', `a claimed pool volume's PV is reserved only for ${reserved.namespace}/${reserved.name}, with no UID`);
  }
  return { allowed: true, reason: 'AUTHORIZED' };
}

// ---- Orbit Cloud sandboxes (docs/sandbox-design.md §4.1) ------------------------------------------------------

/**
 * The sandbox namespace's guard: the second configuration of the same webhook
 * (deploy/managed-runner/admission/sandbox-pod-admission-webhook.template.json), selected by the namespace
 * `orbit-cloud-sandboxes`, `failurePolicy: Fail`. A row-driven whitelist, as the runner guard is driven by its
 * mapping: a Pod CREATE there is admitted only from the sandbox manager's identity, only under a name a
 * `ManagedSandbox` row of this deployment expects (or the canary's), only in the state that row's lifecycle creates
 * that Pod in, and only as exactly the Pod `managed-sandbox-pods.ts` builds from the row and the profile. Any other
 * image, claim, command, capability, volume, runtime class, DNS policy, token, service link, host path or namespace,
 * privileged container, ephemeral container, resource amount, label or annotation is a difference and is refused.
 * An UPDATE may not change the spec, the labels or the annotations; `pods/ephemeralcontainers` and `pods/resize` are
 * refused outright.
 */

/** What the sandbox decision reads of the row a Pod's name points at. */
export interface SandboxAdmissionRow extends SandboxPodRow {
  kind?: 'ANDROID' | 'LINUX' | 'WINDOWS' | 'MACOS';
  androidProfile?: string | null;
  windowsProfile?: string | null;
  reservedDiskGiB?: number;
  reservedAttachments?: number;
  state: ManagedSandboxState;
  /** The state a QUEUED row goes back to (§16.1); absent or null otherwise. */
  queuedFrom?: ManagedSandboxState | null;
  pvcName: string | null;
  reservedPods: number;
}

export interface SandboxAdmissionPolicy {
  sandbox: ManagedRunnerSandboxProfile;
  /** This deployment: the profile's environment, which every row and object of it carries. */
  deploymentId: string;
  /** The sandbox switch (managed-runner-sandbox-gate.ts). Off, no sandbox Pod is created. */
  enabled: boolean;
}

/**
 * The states in which the manager's lifecycle creates each Pod of a row (§6). A QUEUED row expects the Pod of the
 * state it left (§16.3): a queue pass asks for that Pod under the row's name before it moves the row back.
 */
const CREATED_IN: Readonly<Record<'unpack' | 'run', readonly ManagedSandboxState[]>> = {
  unpack: ['UNPACKING'],
  run: ['STARTING', 'WAKING'],
};

function sameJson(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * The decision for one Pod request in the sandbox namespace. `row` is the `ManagedSandbox` whose id the Pod's name
 * carries, read from the database, or null where none does (and for the canary, whose name carries no row).
 */
export function decideSandboxPodAdmission(
  request: PodAdmissionRequest,
  row: SandboxAdmissionRow | null,
  policy: SandboxAdmissionPolicy,
): PodAdmissionDecision {
  if (request.resource?.resource !== undefined && request.resource.resource !== 'pods') {
    return deny('UNEXPECTED_RESOURCE', `this guard reviews Pods, not ${request.resource.resource}`);
  }
  if (request.namespace !== policy.sandbox.context.namespace) {
    return deny('NOT_THE_SANDBOX_NAMESPACE', `the sandbox guard reviews only ${policy.sandbox.context.namespace}`);
  }
  if (request.subResource === 'ephemeralcontainers') return deny('EPHEMERAL_CONTAINER', 'no container may be added to a sandbox Pod');
  if (request.subResource === 'resize') return deny('RESIZE', "a sandbox Pod's resources are its reservation and are never resized");
  if (request.operation === 'UPDATE' && !request.subResource) {
    const before = request.oldObject;
    const after = request.object;
    if (!before || !after) return deny('MALFORMED_REQUEST', 'an update needs the Pod before and after');
    if (!sameJson(before.spec, after.spec)) return deny('IMMUTABLE_SHAPE', 'an update may not change a sandbox Pod\'s spec');
    if (!sameJson(before.metadata?.labels, after.metadata?.labels)) return deny('IMMUTABLE_SHAPE', 'an update may not change a sandbox Pod\'s labels');
    if (!sameJson(before.metadata?.annotations, after.metadata?.annotations)) return deny('IMMUTABLE_SHAPE', 'an update may not change a sandbox Pod\'s annotations');
    if (!sameJson(before.metadata?.ownerReferences, after.metadata?.ownerReferences) || !sameJson(before.metadata?.finalizers, after.metadata?.finalizers)) {
      return deny('IMMUTABLE_SHAPE', 'An update may not change sandbox Pod ownership or finalizers.');
    }
    return { allowed: true, reason: 'UNCHANGED' };
  }
  if (request.operation !== 'CREATE' || request.subResource) {
    return deny('UNEXPECTED_OPERATION', `${request.operation}${request.subResource ? ` ${request.subResource}` : ''} on a sandbox Pod`);
  }

  const pod = request.object;
  if (!pod?.metadata || !pod.spec) return deny('MALFORMED_REQUEST', 'a create needs the Pod');
  if (request.userInfo?.username !== policy.sandbox.context.username) {
    return deny('NOT_THE_MANAGER', 'only the sandbox manager may create a Pod in the sandbox namespace');
  }
  if (!policy.enabled) return deny('SANDBOXES_OFF', 'sandboxes are switched off on this deployment');
  const name = pod.metadata.name ?? request.name;
  const named = sandboxPodOfName(name);
  if (!named) return deny('NOT_A_SANDBOX_POD_NAME', `${JSON.stringify(name ?? '')} is not the name of a sandbox Pod`);

  let expected: Pod;
  if (named.kind === 'canary' && name?.startsWith('sandbox-android-canary-')) {
    const config = policy.sandbox.android;
    const profile = pod.metadata.labels?.['orbit.dev/android-profile'];
    if (!config?.enabled || (profile !== 'api36-phone' && profile !== 'api36-tablet')) return deny('NO_PROFILE', 'Unknown Android canary profile.');
    expected = buildAndroidCanaryPod(named.id, policy.deploymentId, policy.sandbox, config, profile);
  } else if (named.kind === 'canary' && name?.startsWith('sandbox-windows-canary-')) {
    // A Windows canary has no row: only its own deterministic template, for a configured profile.
    const config = policy.sandbox.windows;
    const profile = windowsProfiles.find(known => known === pod.metadata.labels?.['orbit.dev/windows-profile']);
    if (!config?.enabled || !profile) return deny('NO_PROFILE', 'Unknown Windows canary profile.');
    expected = buildWindowsCanaryPod(named.id, policy.deploymentId, policy.sandbox, config, profile);
  } else if (named.kind === 'canary') {
    expected = buildSandboxCanaryPod(named.id, policy.deploymentId, policy.sandbox);
  } else if (row?.kind === 'MACOS') {
    return deny('NOT_EXPECTED_NOW', 'A macOS sandbox runs on a Mac and has no Pod.');
  } else if (row?.kind === 'WINDOWS') {
    // docs/windows-sandbox-design.md §4: the row's kind, never the Pod's labels, chooses the template, so a Linux or
    // Android row builds its own Pod and a Windows-shaped one differs from it; and a Windows row builds only this one.
    if (row.id !== named.id || row.deploymentId !== policy.deploymentId || named.kind !== 'run'
        || row.pvcName !== null || row.reservedDiskGiB !== 0 || row.reservedAttachments !== 0 || row.reservedPods !== 1
        || !(row.state === 'STARTING' || (row.state === 'QUEUED' && row.queuedFrom === 'STARTING'))) {
      return deny('NOT_EXPECTED_NOW', 'The Windows row does not authorize this run Pod.');
    }
    try { expected = buildWindowsSandboxRunPod(row, policy.sandbox); }
    catch { return deny('NO_PROFILE', 'Windows image or reservation differs from its configured profile.'); }
  } else if (row?.kind === 'ANDROID') {
    if (row.id !== named.id || row.deploymentId !== policy.deploymentId || named.kind !== 'run'
        || row.pvcName !== null || row.reservedDiskGiB !== 0 || row.reservedAttachments !== 0 || row.reservedPods !== 1
        || !(row.state === 'STARTING' || (row.state === 'QUEUED' && row.queuedFrom === 'STARTING'))) {
      return deny('NOT_EXPECTED_NOW', 'The Android row does not authorize this run Pod.');
    }
    try { expected = buildAndroidSandboxRunPod(row, policy.sandbox); }
    catch { return deny('NO_PROFILE', 'Android image or reservation differs from its configured profile.'); }
  } else {
    if (!row || row.id !== named.id) return deny('NO_SUCH_SANDBOX', `no sandbox ${named.id} expects this Pod`);
    if (row.deploymentId !== policy.deploymentId) return deny('NOT_THIS_DEPLOYMENT', `sandbox ${row.id} belongs to another deployment`);
    if (row.pvcName !== sandboxPvcName(row.id)) return deny('NOT_THE_VOLUME', `sandbox ${row.id} has no volume of the sandbox shape`);
    const state = row.state === 'QUEUED' && row.queuedFrom ? row.queuedFrom : row.state;
    if (!CREATED_IN[named.kind].includes(state)) {
      const queued = row.state === 'QUEUED' ? ` (queued from ${row.queuedFrom ?? 'no state'})` : '';
      return deny('NOT_EXPECTED_NOW', `sandbox ${row.id} is ${row.state}${queued}: its ${named.kind} Pod is created only while ${CREATED_IN[named.kind].join(' or ')}`);
    }
    if (row.reservedPods !== 1) return deny('NOT_RESERVED', `sandbox ${row.id} holds no compute reservation`);
    if (named.kind === 'unpack' && !row.imageDigest) return deny('NO_DIGEST', `sandbox ${row.id} has no resolved image digest`);
    expected = named.kind === 'unpack' ? buildSandboxUnpackPod(row, policy.sandbox) : buildSandboxRunPod(row, policy.sandbox);
  }
  const problem = sandboxShapeProblem(pod, expected);
  return problem ? deny('NOT_THE_SANDBOX_SHAPE', `the Pod is not the sandbox ${named.kind} Pod: ${problem}`) : { allowed: true, reason: 'AUTHORIZED' };
}

/**
 * Why `pod` is not `expected`: first the §4.1 refusals by name, so a refusal says which rule it broke, then any
 * other difference from the exact shape.
 */
function sandboxShapeProblem(pod: Pod, expected: Pod): string | null {
  const spec = pod.spec as Record<string, unknown>;
  const all = [...containersOf(pod, 'initContainers'), ...containersOf(pod, 'containers')];
  if (spec.hostNetwork === true || spec.hostPID === true || spec.hostIPC === true || spec.hostUsers === true) return 'it uses a host namespace';
  if (spec.hostUsers !== undefined) return 'it sets hostUsers';
  if (volumesOf(pod).some((v) => v.hostPath !== undefined)) return 'it has a host path';
  if (all.some((c) => (c.securityContext as Record<string, unknown> | undefined)?.privileged === true)) return 'a container is privileged';
  if (containersOf(pod, 'ephemeralContainers').length > 0) return 'it has ephemeral containers';
  if (spec.runtimeClassName !== expected.spec.runtimeClassName) return `it does not run under the RuntimeClass ${String(expected.spec.runtimeClassName)}`;
  if (spec.automountServiceAccountToken !== false) return 'it mounts a service account token';
  if (spec.enableServiceLinks !== false) return 'it has service links';
  if (spec.dnsPolicy !== 'None') return 'it uses the cluster\'s DNS';
  const expectedAll = [...containersOf(expected, 'initContainers'), ...containersOf(expected, 'containers')];
  if (all.length !== expectedAll.length || all.some((c, i) => c.image !== expectedAll[i].image)) return 'a container runs another image';
  if (!sameJson(claimNamesOf(pod), claimNamesOf(expected))) return 'it does not use exactly the sandbox\'s claim';
  const capabilities = all.map((c) => ((c.securityContext as Record<string, any> | undefined)?.capabilities?.add ?? []) as unknown[]);
  const expectedCapabilities = expectedAll.map((c) => ((c.securityContext as Record<string, any> | undefined)?.capabilities?.add ?? []) as unknown[]);
  if (!sameJson(capabilities, expectedCapabilities)) return 'a container adds a capability the shape does not';
  // Only the two Windows Localhost profiles, and only where the shape has them: any other type or name is refused.
  if (canonicalJson(securityProfilesOf(pod)) !== canonicalJson(securityProfilesOf(expected))) return 'a seccompProfile or appArmorProfile differs from the shape';
  return sandboxPodDifference(pod, expected);
}

/** JSON with every object's keys sorted, so two objects with the same fields compare equal whatever order they arrive in. */
function canonicalJson(value: unknown): string {
  const sorted = (v: unknown): unknown => Array.isArray(v) ? v.map(sorted)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, x]) => [k, sorted(x)])) : v;
  return JSON.stringify(sorted(value ?? null));
}

function securityProfilesOf(pod: Pod): unknown[] {
  const of = (context: unknown) => {
    const c = (context ?? {}) as Record<string, unknown>;
    return [c.seccompProfile ?? null, c.appArmorProfile ?? null];
  };
  const spec = pod.spec as Record<string, unknown>;
  return [of(spec.securityContext), ...[...containersOf(pod, 'initContainers'), ...containersOf(pod, 'containers')].map(c => of(c.securityContext))];
}

/** A Pod request in the sandbox namespace on a deployment whose profile has no sandbox section: refused, closed. */
export function noSandboxesDecision(): PodAdmissionDecision {
  return deny('NO_SANDBOXES', 'this deployment has no sandboxes, so no Pod is admitted in the sandbox namespace');
}

/**
 * The `pods/exec` guard (deploy/managed-runner/admission/sandbox-exec-admission-webhook.template.json): a CONNECT
 * configuration over every namespace whose `matchConditions` send Orbit only the sandbox manager's own requests, so
 * an operator's `kubectl exec` never reaches Orbit and keeps working while Orbit is down. The manager may exec only
 * into a sandbox's run Pod; anywhere else, a runner's Pod included, and `attach` or `portforward` anywhere, is
 * refused, beside its Role, which grants exec only in the sandbox namespace.
 */
export function decidePodExecAdmission(request: PodAdmissionRequest, sandbox: ManagedRunnerSandboxProfile | undefined): PodAdmissionDecision {
  // Only an installed exec configuration sends a CONNECT; without the profile's sandbox section there is no manager to admit.
  if (!sandbox) return deny('NO_SANDBOXES', 'this deployment has no sandboxes, so no exec is admitted');
  if (request.userInfo?.username !== sandbox.context.username) return { allowed: true, reason: 'NOT_MANAGED' };
  const what = `${request.operation} ${request.subResource ?? ''}`.trim();
  if (request.namespace !== sandbox.context.namespace) {
    return deny('EXEC_OUTSIDE_SANDBOXES', `the sandbox manager may not ${what} in ${request.namespace ?? '(no namespace)'}: only in ${sandbox.context.namespace}`);
  }
  if (request.operation !== 'CONNECT' || request.subResource !== 'exec') return deny('UNEXPECTED_OPERATION', `the sandbox manager may not ${what}`);
  if (sandboxPodOfName(request.name)?.kind !== 'run') {
    return deny('NOT_A_RUN_POD', `the sandbox manager may exec only into a sandbox's run Pod, not ${JSON.stringify(request.name ?? '')}`);
  }
  return { allowed: true, reason: 'AUTHORIZED' };
}

/** What the webhook reads from the database for an expose policy's create: the sandbox, and its routes. */
export interface ExposePolicyRow {
  deploymentId: string;
  kind: ManagedSandboxKind;
  state: ManagedSandboxState;
  /** The account's own switch (Settings → Sandboxes, `previewsEnabled`). */
  accountPreviews: boolean;
  /** Its preview routes that are not revoked. */
  routes: number;
}

/**
 * The webhook's decision on an `expose-<sandbox id>` NetworkPolicy (docs/cloud-services-design.md §2.3), the sibling of
 * `decideMountPeerPolicyAdmission`. From the manager: a create only for a RUNNING Linux sandbox of this deployment with
 * a preview route (`row`), exactly as buildExposePolicy makes it; a delete only of an expose policy; nothing else. No
 * name but an expose policy's passes here, `sandbox-egress` included, and no operation changes a policy in place.
 */
export function decideExposePolicyAdmission(
  request: PolicyAdmissionRequest,
  row: ExposePolicyRow | null,
  policy: { namespace: string; managerUsername: string; deploymentId: string; edgeNamespace: string | null; on: boolean },
): PodAdmissionDecision {
  if (request.userInfo?.username !== policy.managerUsername) return { allowed: true, reason: 'NOT_MANAGED' };
  if (request.namespace !== policy.namespace) return deny('NOT_THE_SANDBOX_NAMESPACE', `the sandbox manager writes NetworkPolicies only in ${policy.namespace}`);
  const name = request.name || request.object?.metadata?.name || request.oldObject?.metadata?.name;
  const sandboxId = sandboxOfExposePolicy(name);
  if (!sandboxId) return deny('NOT_AN_EXPOSE_POLICY', `only an expose-<sandbox id> NetworkPolicy opens a preview, not ${JSON.stringify(name ?? '')}`);
  if (request.operation === 'DELETE') return { allowed: true, reason: 'AUTHORIZED' };
  if (request.operation !== 'CREATE') return deny('UNEXPECTED_OPERATION', `the sandbox manager may not ${request.operation} an expose policy: it replaces one`);
  if (!policy.on || !policy.edgeNamespace) return deny('PREVIEWS_OFF', 'previews are off on this deployment');
  if (!row || row.deploymentId !== policy.deploymentId || row.kind !== 'LINUX' || row.state !== 'RUNNING') {
    return deny('NO_RUNNING_SANDBOX', `sandbox ${sandboxId} is no running Linux sandbox of this deployment`);
  }
  if (!row.accountPreviews) return deny('PREVIEWS_OFF', `previews are turned off for the account of sandbox ${sandboxId}`);
  if (row.routes === 0) return deny('NO_LIVE_PREVIEW', `sandbox ${sandboxId} has no preview route`);
  const object = request.object;
  if (!object?.metadata || !object.spec) return deny('MALFORMED_REQUEST', 'a create needs the NetworkPolicy');
  const owner = object.metadata.ownerReferences?.[0]?.uid;
  if (!owner) return deny('NOT_OWNED_BY_THE_RUN_POD', "an expose policy is owned by the sandbox's run Pod");
  const expected = buildExposePolicy({ namespace: policy.namespace, deploymentId: policy.deploymentId, sandboxId, runPodUid: owner, edgeNamespace: policy.edgeNamespace });
  const differs = policyDifference(object, expected);
  return differs ? deny('NOT_THE_EXPOSE_POLICY', `the policy is not the one the sandbox's routes make: ${differs} differ`) : { allowed: true, reason: 'AUTHORIZED' };
}

// ---- Orbit Cloud hosted services (docs/cloud-services-design.md §3.3, §3.4; milestone S1) --------------------

/** What the service Pod admission decision reads of a `ManagedService` row. */
export interface ServiceAdmissionRow extends ServicePodRow {
  state: ManagedServiceState;
  queuedFrom?: ManagedServiceState | null;
  reservedPods: number;
  /** The volume a backup job's Pod may mount now, and whether it may write to it; null while there is no job. */
  backupPodClaim?: string | null;
  backupPodWrites?: boolean;
}

export interface ServiceAdmissionPolicy {
  sandbox: ManagedRunnerSandboxProfile;
  services: ManagedRunnerServicesProfile;
  deploymentId: string;
  /** The hosted services switch (`ORBIT_MANAGED_RUNNER_SERVICES_ENABLED`). Off, no service Pod is admitted. */
  enabled: boolean;
}

const SERVICE_POD_CREATED_IN: Readonly<Record<Exclude<ServicePodKind, 'backup'>, readonly ManagedServiceState[]>> = {
  unpack: ['PROVISIONING', 'DEPLOYING'],
  copy: ['PROVISIONING', 'DEPLOYING'],
  run: ['DEPLOYING', 'RUNNING'],
};

/**
 * Extra secret-isolation checks for service Pods (§3.4): never admit `envFrom`, any Kubernetes `Secret` volume,
 * or any container env var outside `expected` (which has only `ORBIT_SANDBOX_PROBE_TARGETS` on the run Pod and
 * none on unpack). Service secrets enter exclusively via `ctl configure-service` stdin into supervisor RAM.
 */
function serviceSecretSpecProblem(pod: Pod): string | null {
  for (const volume of volumesOf(pod)) {
    if ((volume as Record<string, unknown>).secret !== undefined) {
      return 'a service Pod may never mount a Kubernetes Secret volume';
    }
  }
  const all = [...containersOf(pod, 'initContainers'), ...containersOf(pod, 'containers')];
  for (const c of all) {
    if (c.envFrom !== undefined) return 'a service Pod may never use envFrom';
  }
  return null;
}

/**
 * Admission decision for one Pod request in `orbit-cloud-services`
 * (`deploy/managed-runner/services/pod-admission-webhook.template.json`, `failurePolicy: Fail`).
 * Only the dedicated service manager identity may create a Pod matching `buildServiceRunPod` or
 * `buildServiceUnpackPod` for a `ManagedService` row of this deployment in an authorized state.
 */
export function decideServicePodAdmission(
  request: PodAdmissionRequest,
  row: ServiceAdmissionRow | null,
  policy: ServiceAdmissionPolicy,
): PodAdmissionDecision {
  if (request.resource?.resource !== undefined && request.resource.resource !== 'pods') {
    return deny('UNEXPECTED_RESOURCE', `this guard reviews Pods, not ${request.resource.resource}`);
  }
  if (request.namespace !== policy.services.context.namespace) {
    return deny('NOT_THE_SERVICES_NAMESPACE', `the service guard reviews only ${policy.services.context.namespace}`);
  }
  if (request.subResource === 'ephemeralcontainers') {
    return deny('EPHEMERAL_CONTAINER', 'no container may be added to a hosted service Pod');
  }
  if (request.subResource === 'resize') {
    return deny('RESIZE', "a hosted service Pod's resources are its reservation and are never resized");
  }
  if (request.operation === 'UPDATE' && !request.subResource) {
    const before = request.oldObject;
    const after = request.object;
    if (!before || !after) return deny('MALFORMED_REQUEST', 'an update needs the Pod before and after');
    if (!sameJson(before.spec, after.spec)) return deny('IMMUTABLE_SHAPE', "an update may not change a hosted service Pod's spec");
    if (!sameJson(before.metadata?.labels, after.metadata?.labels)) return deny('IMMUTABLE_SHAPE', "an update may not change a hosted service Pod's labels");
    if (!sameJson(before.metadata?.annotations, after.metadata?.annotations)) return deny('IMMUTABLE_SHAPE', "an update may not change a hosted service Pod's annotations");
    if (!sameJson(before.metadata?.ownerReferences, after.metadata?.ownerReferences) || !sameJson(before.metadata?.finalizers, after.metadata?.finalizers)) {
      return deny('IMMUTABLE_SHAPE', 'An update may not change hosted service Pod ownership or finalizers.');
    }
    return { allowed: true, reason: 'UNCHANGED' };
  }
  if (request.operation !== 'CREATE' || request.subResource) {
    return deny('UNEXPECTED_OPERATION', `${request.operation}${request.subResource ? ` ${request.subResource}` : ''} on a hosted service Pod`);
  }

  const pod = request.object;
  if (!pod?.metadata || !pod.spec) return deny('MALFORMED_REQUEST', 'a create needs the Pod');
  if (request.userInfo?.username !== policy.services.context.username) {
    return deny('NOT_THE_MANAGER', 'only the hosted service manager may create a Pod in the services namespace');
  }
  if (!policy.enabled) return deny('SERVICES_OFF', 'hosted services are switched off on this deployment');

  const name = pod.metadata.name ?? request.name;
  const named = servicePodOfName(name);
  if (!named) return deny('NOT_A_SERVICE_POD_NAME', `${JSON.stringify(name ?? '')} is not the name of a hosted service Pod`);
  if (!row || row.id !== named.id) return deny('NO_SUCH_SERVICE', `no hosted service ${named.id} expects this Pod`);
  if (row.deploymentId !== policy.deploymentId) return deny('NOT_THIS_DEPLOYMENT', `service ${row.id} belongs to another deployment`);
  if (!isServicePvcName(row.id, row.pvcName)) return deny('NOT_THE_VOLUME', `service ${row.id} has no volume of the service shape`);
  if (named.kind === 'backup') return decideServiceBackupPod(pod, row, policy);
  const effectiveState = row.state === 'QUEUED' && row.queuedFrom ? row.queuedFrom : row.state;
  if (!SERVICE_POD_CREATED_IN[named.kind].includes(effectiveState)) {
    const queued = row.state === 'QUEUED' ? ` (queued from ${row.queuedFrom ?? 'no state'})` : '';
    return deny(
      'NOT_EXPECTED_NOW',
      `service ${row.id} is ${row.state}${queued}: its ${named.kind} Pod is created only while ${SERVICE_POD_CREATED_IN[named.kind].join(' or ')}`,
    );
  }
  if (row.reservedPods !== 1) return deny('NOT_RESERVED', `service ${row.id} holds no compute reservation`);
  if (named.kind === 'unpack' && (!row.next?.imageRef || !row.next.imageDigest)) {
    return deny('NO_DIGEST', `service ${row.id} has no component waiting for an image with a resolved digest`);
  }
  if (named.kind === 'copy' && row.next?.sourceKind !== 'SANDBOX') {
    return deny('NOT_A_SANDBOX_SOURCE', 'the copier needs a sandbox source');
  }
  const secretProblem = serviceSecretSpecProblem(pod);
  if (secretProblem) return deny('SERVICE_SECRET_IN_POD_SPEC', `the Pod violates service secret isolation: ${secretProblem}`);

  const expected = named.kind === 'unpack'
    ? buildServiceUnpackPod(row, policy.sandbox, policy.services.context.namespace)
    : named.kind === 'copy'
      ? buildServiceCopyPod(row, policy.sandbox, policy.services.context.namespace)
      : buildServiceRunPod(row, policy.sandbox, policy.services.context.namespace);
  const problem = sandboxShapeProblem(pod, expected);
  return problem ? deny('NOT_THE_SERVICE_SHAPE', `the Pod is not the service ${named.kind} Pod: ${problem}`) : { allowed: true, reason: 'AUTHORIZED' };
}

/** A backup Pod runs beside the app or while it is stopped, on the volume its job names and no other (§9.8). */
function decideServiceBackupPod(pod: Pod, row: ServiceAdmissionRow, policy: ServiceAdmissionPolicy): PodAdmissionDecision {
  const claim = row.backupPodClaim;
  if (!claim || row.state === 'DELETED') return deny('NOT_EXPECTED_NOW', `service ${row.id} has no backup job at work`);
  if (!isServicePvcName(row.id, claim)) return deny('NOT_THE_VOLUME', `the backup job of service ${row.id} names no volume of the service shape`);
  if (row.backupPodWrites && claim === row.pvcName) return deny('NOT_THE_VOLUME', "a backup job may not write to the app's own volume");
  const secretProblem = serviceSecretSpecProblem(pod);
  if (secretProblem) return deny('SERVICE_SECRET_IN_POD_SPEC', `the Pod violates service secret isolation: ${secretProblem}`);
  const expected = buildServiceBackupPod(
    { id: row.id, deploymentId: row.deploymentId, backupPodClaim: claim, backupPodWrites: row.backupPodWrites ?? false },
    policy.sandbox, policy.services.context.namespace,
  );
  const problem = sandboxShapeProblem(pod, expected);
  return problem ? deny('NOT_THE_SERVICE_SHAPE', `the Pod is not the service backup Pod: ${problem}`) : { allowed: true, reason: 'AUTHORIZED' };
}

/** A Pod request in `orbit-cloud-services` on a deployment whose profile has no `services` section: refused, closed. */
export function noServicesDecision(): PodAdmissionDecision {
  return deny('NO_SERVICES', 'this deployment has no hosted services, so no Pod is admitted in the services namespace');
}

/** What `decideServiceExecAdmission` reads of the target service row. */
export interface ServiceExecRow {
  deploymentId: string;
  state: ManagedServiceState;
  podName: string | null;
  /** What the copier is told; read for a copier alone. */
  volume?: ServiceVolume;
  backupPodClaim?: string | null;
}

/**
 * Admission decision for `pods/exec`, `pods/attach`, and `pods/portforward` CONNECT requests by the hosted
 * service manager (`deploy/managed-runner/services/exec-admission-webhook.template.json`, `failurePolicy: Fail`).
 *
 * Strictly enforces §3.4 ("no agent exec path"):
 *   - refuses `pods/attach` and `pods/portforward` everywhere;
 *   - refuses any namespace outside `orbit-cloud-services`;
 *   - admits `/.orbit/init ctl configure-service` on the active run Pod and
 *     `/.orbit/init import-release`, with the release and folders of the row, on the sandbox promotion copier;
 *   - admits `/.orbit/init service-backup` on the backup Pod while its job is at work;
 *   - admits `/.orbit/init service-wal` on the active run Pod;
 *   - these commands require the exact argv, their designated container, stdin, stdout, stderr and no TTY;
 *   - admits the reads `/.orbit/init ctl service-logs` and `/.orbit/init ctl status` on the active run Pod, without stdin.
 */
export function decideServiceExecAdmission(
  request: PodAdmissionRequest,
  row: ServiceExecRow | null,
  policy: { services: ManagedRunnerServicesProfile | undefined; deploymentId: string; enabled: boolean },
): PodAdmissionDecision {
  const services = policy.services;
  if (!services) return deny('NO_SERVICES', 'this deployment has no hosted services, so no service exec is admitted');
  if (request.userInfo?.username !== services.context.username) return { allowed: true, reason: 'NOT_MANAGED' };
  const what = `${request.operation} ${request.subResource ?? ''}`.trim();
  if (request.namespace !== services.context.namespace) {
    return deny('EXEC_OUTSIDE_SERVICES', `the service manager may not ${what} in ${request.namespace ?? '(no namespace)'}: only in ${services.context.namespace}`);
  }
  if (request.operation !== 'CONNECT' || request.subResource !== 'exec') {
    return deny('UNEXPECTED_OPERATION', `the service manager may not ${what}`);
  }
  if (!policy.enabled) return deny('SERVICES_OFF', 'hosted services are switched off on this deployment');
  const named = servicePodOfName(request.name);
  if (!named || named.kind === 'unpack') {
    return deny('NOT_A_SERVICE_RUN_POD', `only run, backup and promotion copier Pods accept service manager exec: ${JSON.stringify(request.name ?? '')} is refused`);
  }
  if (named.kind === 'backup') {
    const exec = request.object as unknown as Record<'container' | 'tty' | 'stdin' | 'stdout' | 'stderr' | 'command', unknown> | undefined;
    return row && row.deploymentId === policy.deploymentId && row.backupPodClaim && row.state !== 'DELETED'
      && exec?.container === SERVICE_COPY_CONTAINER && exec.tty !== true && exec.stdin === true && exec.stdout === true
      && exec.stderr === true && sameJson(exec.command, SERVICE_BACKUP_COMMAND)
      ? { allowed: true, reason: 'AUTHORIZED' }
      : deny('SERVICE_EXEC_REFUSED', `service ${named.id} has no backup job that runs this command`);
  }
  if (!row || row.deploymentId !== policy.deploymentId || row.podName !== request.name || (row.state !== 'DEPLOYING' && row.state !== 'RUNNING')) {
    return deny('SERVICE_EXEC_REFUSED', `service ${named.id} does not authorize exec in its current state`);
  }
  const options = request.object as unknown as {
    container?: unknown;
    tty?: unknown;
    stdin?: unknown;
    stdout?: unknown;
    stderr?: unknown;
    command?: unknown;
  } | undefined;
  const argv = options?.command;
  const copier = named.kind === 'copy';
  const fill = row.volume?.next;
  if (copier && (fill?.sourceKind !== 'SANDBOX' || row.state !== 'DEPLOYING')) {
    return deny('SERVICE_EXEC_REFUSED', 'the copier only accepts a sandbox promotion during deployment');
  }
  if (copier) {
    const exactImport = [false, true].some((dropPrevious) =>
      (!dropPrevious || fill!.previousRootDir !== null) && sameJson(argv, serviceImportCommand(fill!, dropPrevious)));
    if (
      options?.container !== SERVICE_COPY_CONTAINER
      || options.tty === true
      || options.stdin !== true
      || options.stdout !== true
      || options.stderr !== true
      || !exactImport
    ) {
      return deny(
        'SERVICE_EXEC_REFUSED',
        'the service manager must use the admitted Pod command with stdin and without a TTY',
      );
    }
    return { allowed: true, reason: 'AUTHORIZED' };
  }
  const exactConfigure = Array.isArray(argv)
    && argv.length === SERVICE_CONFIGURE_COMMAND.length
    && SERVICE_CONFIGURE_COMMAND.every((part, i) => argv[i] === part);
  const validLogs = isValidServiceLogsCommand(argv);
  const exactStatus = Array.isArray(argv)
    && argv.length === SERVICE_STATUS_COMMAND.length
    && SERVICE_STATUS_COMMAND.every((part, i) => argv[i] === part);
  const validConfigureOpts = (exactConfigure || sameJson(argv, SERVICE_LOG_COLLECT_COMMAND)) && options?.stdin === true;
  const validReadOpts = (validLogs || exactStatus) && options?.stdin !== true;
  if (
    options?.container !== SERVICE_RUN_CONTAINER
    || options.tty === true
    || options.stdout !== true
    || options.stderr !== true
    || (!validConfigureOpts && !validReadOpts)
  ) {
    return deny(
      'SERVICE_EXEC_REFUSED',
      'the service manager must use an admitted Pod command (configure-service, service-logs, status or service-wal) without a TTY',
    );
  }
  return { allowed: true, reason: 'AUTHORIZED' };
}

/** What `decideServiceExposePolicyAdmission` reads of the service and its route. */
export interface ServiceExposePolicyRow {
  deploymentId: string;
  state: ManagedServiceState;
  /** The account's own switch (`servicesEnabled`). */
  accountServices: boolean;
  /** Live (non-revoked) routes targeting this service. */
  routes: number;
}

/**
 * Admission decision for `orbit-service-manager` NetworkPolicy writes in `orbit-cloud-services`
 * (`deploy/managed-runner/services/policy-admission-webhook.template.json`, `failurePolicy: Fail`).
 * Only `expose-<serviceId>` CREATE (exact match to `buildServiceExposePolicy` for an active service with a
 * live route) and DELETE are admitted; `sandbox-egress` and any in-place UPDATE are refused outright.
 */
export function decideServiceExposePolicyAdmission(
  request: PolicyAdmissionRequest,
  row: ServiceExposePolicyRow | null,
  policy: { namespace: string; managerUsername: string; deploymentId: string; edgeNamespace: string | null; on: boolean },
): PodAdmissionDecision {
  if (request.userInfo?.username !== policy.managerUsername) return { allowed: true, reason: 'NOT_MANAGED' };
  if (request.namespace !== policy.namespace) {
    return deny('NOT_THE_SERVICES_NAMESPACE', `the service manager writes NetworkPolicies only in ${policy.namespace}`);
  }
  const name = request.name || request.object?.metadata?.name || request.oldObject?.metadata?.name;
  const serviceId = serviceOfExposePolicy(name);
  if (!serviceId) {
    return deny('NOT_AN_EXPOSE_POLICY', `only an expose-<service id> NetworkPolicy opens a hosted service, not ${JSON.stringify(name ?? '')}`);
  }
  if (request.operation === 'DELETE') return { allowed: true, reason: 'AUTHORIZED' };
  if (request.operation !== 'CREATE') {
    return deny('UNEXPECTED_OPERATION', `the service manager may not ${request.operation} an expose policy: it replaces one`);
  }
  if (!policy.on || !policy.edgeNamespace) return deny('SERVICES_OFF', 'hosted services are off on this deployment');
  if (!row || row.deploymentId !== policy.deploymentId || (row.state !== 'DEPLOYING' && row.state !== 'RUNNING')) {
    return deny('NO_ACTIVE_SERVICE', `service ${serviceId} is not an active hosted service of this deployment`);
  }
  if (!row.accountServices) return deny('SERVICES_OFF', `hosted services are turned off for the account of service ${serviceId}`);
  if (row.routes === 0) return deny('NO_LIVE_SERVICE_ROUTE', `service ${serviceId} has no active route`);
  const object = request.object;
  if (!object?.metadata || !object.spec) return deny('MALFORMED_REQUEST', 'a create needs the NetworkPolicy');
  const owner = object.metadata.ownerReferences?.[0]?.uid;
  if (!owner) return deny('NOT_OWNED_BY_THE_RUN_POD', "an expose policy is owned by the service's run Pod");
  const expected = buildServiceExposePolicy({
    namespace: policy.namespace,
    deploymentId: policy.deploymentId,
    serviceId,
    runPodUid: owner,
    edgeNamespace: policy.edgeNamespace,
  });
  const differs = policyDifference(object, expected);
  return differs ? deny('NOT_THE_EXPOSE_POLICY', `the policy is not the one the service's route makes: ${differs} differ`) : { allowed: true, reason: 'AUTHORIZED' };
}
