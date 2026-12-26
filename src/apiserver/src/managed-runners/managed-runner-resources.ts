import type { PersistentVolume, PersistentVolumeClaim, Pod, Secret } from './kube-client';
import { quantityUnits, storageQuantity, storageShare, vmMemory, VM_SCRATCH_BYTES } from './managed-runner-capacity';
import { selectsVm, type ManagedRunnerProfile } from './managed-runner-profile';

/**
 * The Kubernetes objects of one managed runner, built exactly as deploy/managed-runner describes
 * them, and the identity checks the manager applies to whatever it finds under their names.
 *
 *   PVC     mr-data-<runner uuid>   deploy/managed-runner/storage/pvc.template.json
 *   Pod     mr-<runner uuid>        deploy/managed-runner/runner-pod.yaml.example
 *   Secret  mr-boot-<runner uuid>   the bootstrap credential of the Pod's generation; for a VM-shaped Pod,
 *                                   mr-boot-<runner uuid>-<generation>
 *
 * Names come from the canonical runner UUID and nothing else (a CHECK on `managed_runner` holds the
 * PVC and Pod names to it), so a retried or concurrent create can only ever meet the same object.
 * The PVC has no owner reference: no Pod, Job or other disposable compute owns a data volume.
 *
 * A managed runner does not enroll: its row already exists, so the manager issues that row's
 * credential itself, for one generation, and hands it over in the bootstrap Secret — mounted at
 * /run/orbit-bootstrap, the credential named by ORBIT_RUNNER_CREDENTIAL_FILE and its generation
 * beside it. The control plane keeps only the credential's hash (docs/managed-runner-design.md,
 * "Identity and durable mapping"). The Pod tells the runner which instance it is through the
 * Downward API: its generation annotation and its own UID, as ORBIT_MANAGED_RUNNER_GENERATION and
 * ORBIT_MANAGED_RUNNER_POD_UID, which the image entrypoint checks against the Secret and the runner
 * sends with every request (managed-runner-instance.ts).
 *
 * With the profile's `files` section the Pod also receives the Drive (docs/drive-technical-design.md
 * §6.1): one inline CSI volume of the `drive.orbit.dev` node plugin, naming only the runner, mounted in the runner
 * container at /run/orbit-drive with HostToContainer propagation. Nothing else of the Pod changes: the runner
 * container's security context is the same with or without it. The plugin reads that generation's mount credential
 * from Secret `mrf-<runner uuid>` in the files namespace, which the manager writes (`buildDriveMountSecret`) and the
 * runner never sees. That rule is the runc Pod's: a VM-shaped Pod (`buildManagedVmPod`) has no drive volume, its
 * mount credential is the `drive-token` key of its bootstrap Secret, and the launcher hands it to the guest on the
 * config disk, where the Drive client runs as guest root and the runner's uid cannot read it
 * (docs/drive-technical-design.md §4.3, §6.5; docs/cloud-runner-microvm-evaluation.md §8.1).
 *
 * With the profile's `runner.hostAliases` the Pod also carries them as `spec.hostAliases`, so the server's public name
 * resolves to the deployment's internal address (docs/self-hosting.md, "An internal route for managed runners on
 * Kubernetes"). Without it the Pod is exactly what it was.
 *
 * The Pod carries one finalizer, MANAGED_STOP_REPORT_FINALIZER: deleted by anyone — an operator's
 * `kubectl delete`, an eviction, a drain — it stays, terminal, with its kubelet's report of the stop,
 * until the manager has recorded that report and takes the finalizer off. Without it the kubelet's
 * final delete removes the report within about a second, and the manager, which looks every
 * `pollIntervalSeconds`, finds the Pod gone with no proof of its stop and fences.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export const OWNER_ANNOTATION = 'orbit.dev/owner-id';
export const RUNNER_ANNOTATION = 'orbit.dev/runner-id';
export const GENERATION_ANNOTATION = 'orbit.dev/generation';
export const PVC_UID_ANNOTATION = 'orbit.dev/pvc-uid';

/** The runner name every managed runner reports, and ORBIT_RUNNER_NAME in its Pod. */
export const MANAGED_RUNNER_NAME = 'Orbit Cloud';
/**
 * The manager's finalizer on every Pod it creates: taken off by the manager alone, once it has
 * recorded the Pod's stop (kubernetes-backend.ts, `removeInstance`).
 */
export const MANAGED_STOP_REPORT_FINALIZER = 'orbit.dev/managed-runner-stop-report';
/** The Pod example's grace: beyond the 170-second supervisor/lease/event envelope. */
export const MANAGED_POD_TERMINATION_GRACE_SECONDS = 240;
/**
 * How long past its `deletionTimestamp` a deleted Pod whose containers can no longer report (`podCannotReport`) is
 * left to the manager's ordinary pass before the backstop releases its stop-report finalizer (`stopReportAbandoned`).
 * The kubelet sets the stamp at the delete plus the Pod's grace, so the runner has had its whole termination grace
 * before the stamp, and the manager this much longer to record the kubelet's report itself.
 */
export const MANAGED_STOP_REPORT_RELEASE_GRACE_SECONDS = 300;
export const BOOTSTRAP_MOUNT = '/run/orbit-bootstrap';
/**
 * The data volume's directory mounted at /tmp, on both backends (docker-channel/channel.py says the same).
 * Filled, /tmp gives the writer ENOSPC like the rest of the volume: an emptyDir's sizeLimit was enforced by
 * evicting the whole Pod. The image's init-volume makes it mode 1777; the runner empties it at start and
 * after sessions (runner-go managed_tmp.go).
 */
export const TMP_SUBPATH = '.orbit-tmp';
export const BOOTSTRAP_KEY = 'token';
/** The bootstrap Secret's second key: the generation its credential was issued for. */
export const BOOTSTRAP_GENERATION_KEY = 'generation';
export const CREDENTIAL_FILE_ENV = 'ORBIT_RUNNER_CREDENTIAL_FILE';
/** The instance identity the runner sends (runner-go managed_instance.go), from the Downward API. */
export const GENERATION_ENV = 'ORBIT_MANAGED_RUNNER_GENERATION';
export const POD_UID_ENV = 'ORBIT_MANAGED_RUNNER_POD_UID';
/** The Drive CSI driver, and where the runner container receives the drive's plain parent directory. */
export const DRIVE_CSI_DRIVER = 'drive.orbit.dev';
export const DRIVE_VOLUME = 'orbit-drive';
export const DRIVE_MOUNT = '/run/orbit-drive';
/**
 * The drivers of Pods created under the drive's earlier names, each with where it mounts: `documents.orbit.dev` at
 * /run/orbit-documents and, before that, `files.orbit.dev` at /run/orbit-files. The manager creates none; admission
 * still accepts them while such Pods drain (deploy/managed-runner/drive-csi/README.md, "Moving from an older driver").
 */
export const LEGACY_DRIVE_MOUNTS: Readonly<Record<string, string>> = {
  'documents.orbit.dev': '/run/orbit-documents',
  'files.orbit.dev': '/run/orbit-files',
};

function canonical(runnerId: string): string {
  const id = runnerId.toLowerCase();
  if (!UUID.test(id)) throw new Error(`managed runner names need a canonical runner UUID, got ${JSON.stringify(runnerId)}`);
  return id;
}

export const managedPodName = (runnerId: string): string => `mr-${canonical(runnerId)}`;
export const managedPvcName = (runnerId: string): string => `mr-data-${canonical(runnerId)}`;
export const managedSecretName = (runnerId: string): string => `mr-boot-${canonical(runnerId)}`;
/**
 * A VM-shaped generation's bootstrap Secret, which carries its drive credential too: a name of its own for each
 * generation. A kubelet reads an immutable Secret once and serves that copy for as long as any Pod on its node refers to
 * the name, so under one name a Pod that lingered on the node gave its own credentials to every generation after it.
 */
export const managedVmSecretName = (runnerId: string, generation: number): string => `mr-boot-${canonical(runnerId)}-${generation}`;
/** The runc Pod's mount credential Secret, in the files namespace (never the runner's); the VM shape has none. */
export const driveMountSecretName = (runnerId: string): string => `mrf-${canonical(runnerId)}`;
/** The ConfigMap an operator writes a fencing receipt into (managed-runner-fencing.ts). */
export const managedFencingReceiptName = (runnerId: string): string => `mr-fence-${canonical(runnerId)}`;
/** A dry-run Pod the admission guard must refuse: proof the guard is in force before a real create. */
export const managedAdmissionProbeName = (runnerId: string): string => `mr-${canonical(runnerId)}-admission-probe`;

/** The runner UUID a managed PVC name was derived from, or null for any other name. */
export function runnerIdOfManagedPvc(claimName: string): string | null {
  const match = /^mr-data-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(claimName);
  return match ? match[1] : null;
}

// ── the pool of blank volumes (Tier 5A, docs/managed-runner-volume-pool.md) ─────────────────────────────────────────

/** The label every object of a pool volume carries, naming its `managed_volume_pool` row. */
export const VOLUME_POOL_LABEL = 'orbit.dev/volume-pool';
/** A pool volume's own claim, which exists only while the volume is made. */
export const volumePoolClaimName = (poolId: string): string => `mr-pool-${canonical(poolId)}`;
/** The one Pod that formats and initializes a pool volume. */
export const volumePoolInitPodName = (poolId: string): string => `mr-pool-init-${canonical(poolId)}`;

/** The pool row a claim name was derived from, or null for any other name. */
export function volumePoolIdOfClaim(claimName: string | undefined): string | null {
  const match = /^mr-pool-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(claimName ?? '');
  return match ? match[1] : null;
}

/** The pool row an init Pod name was derived from, or null for any other name. */
export function volumePoolIdOfInitPod(podName: string | undefined): string | null {
  const match = /^mr-pool-init-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(podName ?? '');
  return match ? match[1] : null;
}

/** The capabilities the init-volume step adds, and nothing else: the runner Pod's init container's. */
export const INIT_VOLUME_CAPABILITIES: readonly string[] = ['CHOWN', 'FOWNER', 'DAC_OVERRIDE'];

/**
 * A pool volume's claim: the data volume's shape (`buildManagedPvc`) under the pool's name, owned by nobody. Its PV is
 * made by the same StorageClass as a runner's, which must retain it (`Retain`): deleting this claim once the volume is
 * ready leaves the PV, formatted and initialized, Released for one mapping's claim to take.
 */
export function buildVolumePoolPvc(poolId: string, shape: { storageClass: string; capacity: string }, namespace: string): PersistentVolumeClaim {
  return {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: {
      name: volumePoolClaimName(poolId),
      namespace,
      labels: { 'app.kubernetes.io/name': 'orbit-cloud-volume-pool', [VOLUME_POOL_LABEL]: canonical(poolId) },
    },
    spec: {
      storageClassName: shape.storageClass,
      accessModes: ['ReadWriteOnce'],
      volumeMode: 'Filesystem',
      resources: { requests: { storage: shape.capacity } },
    },
  };
}

/**
 * The Pod that makes a pool volume ready: the runner image's `init-volume` alone, as root with the runner Pod's init
 * container's three capabilities, on the pool claim mounted where a runner's is (/home/orbit, and its `.orbit-tmp` at
 * /tmp). The kubelet's first mount formats the volume (mkfs.xfs), so the runner that later claims it is spared both.
 * No token, Secret, drive, environment, network name or runner label: it can reach nothing a runner can, and there is
 * nothing of a user on the volume to reach. The admission guard admits exactly this (`decidePodAdmission`, for a pool claim).
 */
export function buildVolumePoolInitPod(poolId: string, profile: ManagedRunnerProfile, image = profile.runner.image): Pod {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: volumePoolInitPodName(poolId),
      namespace: profile.kubernetes.namespace,
      labels: {
        'app.kubernetes.io/name': 'orbit-cloud-volume-pool',
        'orbit-test-environment': profile.environmentId,
        [VOLUME_POOL_LABEL]: canonical(poolId),
      },
    },
    spec: {
      restartPolicy: 'Never',
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
      // Formatting a 100 GiB XFS volume and making a few directories: minutes would mean a stuck attach.
      activeDeadlineSeconds: 600,
      securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
      containers: [
        {
          name: 'init-volume',
          image,
          args: ['init-volume'],
          securityContext: {
            runAsUser: 0,
            runAsGroup: 0,
            runAsNonRoot: false,
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ['ALL'], add: [...INIT_VOLUME_CAPABILITIES] },
          },
          resources: profile.runner.resources.init,
          volumeMounts: [
            { name: 'user-state', mountPath: '/home/orbit' },
            { name: 'user-state', mountPath: '/tmp', subPath: TMP_SUBPATH },
          ],
        },
      ],
      volumes: [{ name: 'user-state', persistentVolumeClaim: { claimName: volumePoolClaimName(poolId) } }],
    },
  };
}

/**
 * Why the PV a pool claim was bound to cannot be a pool volume, or null when it can: bound to that claim, of the
 * pool's storage class, a CSI volume, and retained — a PV the StorageClass would delete with its claim would be
 * destroyed when the pool lets go of the claim.
 */
export function volumePoolPvProblem(pv: PersistentVolume, claimUid: string, storageClass: string): string | null {
  if (pv.spec.claimRef?.uid !== claimUid) return 'the PV is bound to another claim';
  if (pv.spec.storageClassName !== storageClass) return 'the PV belongs to another storage class';
  if (!pv.spec.csi?.volumeHandle) return 'the PV has no CSI volume handle';
  if (pv.spec.persistentVolumeReclaimPolicy !== 'Retain') {
    return `the PV's reclaim policy is ${pv.spec.persistentVolumeReclaimPolicy ?? 'unset'}, not Retain: its storage class would delete it with the pool's claim`;
  }
  return null;
}

/**
 * The claimRef that reserves a pool PV for one mapping's fixed-name claim, and nothing else: no UID, which the PV
 * controller writes when that claim binds, so no claim of another name or namespace can bind it meanwhile.
 */
export function reservedClaimRef(runnerId: string, namespace: string) {
  return { kind: 'PersistentVolumeClaim', apiVersion: 'v1', namespace, name: managedPvcName(runnerId) };
}

/** What every builder and check needs to know about the mapping. */
export interface ManagedRunnerIdentity {
  ownerId: string;
  runnerId: string;
  generation: number;
  namespace: string;
}

/**
 * The data volume's claim, asking for `storage`: the runner's storage share (managed-runner-size.ts `runnerVolumeBytes`),
 * by default a runner's of the profile's size. `volumeName`, a pool volume's PV reserved for this claim
 * (`reservedClaimRef`), makes it bind to that PV instead of a new one: the claim is the same fixed-name claim either way,
 * with the same marks.
 */
export function buildManagedPvc(
  identity: ManagedRunnerIdentity,
  profile: ManagedRunnerProfile,
  volumeName?: string,
  storage = storageQuantity(storageShare(profile).durableBytes),
): PersistentVolumeClaim {
  return {
    apiVersion: 'v1',
    kind: 'PersistentVolumeClaim',
    metadata: {
      name: managedPvcName(identity.runnerId),
      namespace: identity.namespace,
      annotations: {
        [OWNER_ANNOTATION]: identity.ownerId,
        [RUNNER_ANNOTATION]: identity.runnerId,
      },
    },
    spec: {
      storageClassName: profile.storage.className,
      accessModes: ['ReadWriteOnce'],
      volumeMode: 'Filesystem',
      resources: { requests: { storage } },
      ...(volumeName ? { volumeName } : {}),
    },
  };
}

/**
 * The bootstrap Secret: the runner credential of `identity.generation`, immutable once created. With `driveToken` it is
 * a VM-shaped generation's, under that generation's own name (`managedVmSecretName`).
 */
export function buildManagedSecret(identity: ManagedRunnerIdentity, credential: string, driveToken?: string): Secret {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    immutable: true,
    metadata: {
      name: driveToken ? managedVmSecretName(identity.runnerId, identity.generation) : managedSecretName(identity.runnerId),
      namespace: identity.namespace,
      labels: { 'app.kubernetes.io/name': 'orbit-cloud-runner' },
      annotations: {
        [OWNER_ANNOTATION]: identity.ownerId,
        [RUNNER_ANNOTATION]: identity.runnerId,
        [GENERATION_ANNOTATION]: String(identity.generation),
      },
    },
    data: {
      [BOOTSTRAP_KEY]: Buffer.from(credential, 'utf8').toString('base64'),
      [BOOTSTRAP_GENERATION_KEY]: Buffer.from(String(identity.generation), 'utf8').toString('base64'),
      ...(driveToken ? { 'drive-token': Buffer.from(driveToken, 'utf8').toString('base64') } : {}),
    },
  };
}

/**
 * The mount credential of `identity.generation`, for the CSI plugin in `namespace` (§4.3, §6.1): the same keys and
 * identity annotations as the bootstrap Secret, immutable, replaced when the generation advances.
 */
export function buildDriveMountSecret(identity: ManagedRunnerIdentity, namespace: string, credential: string): Secret {
  return {
    apiVersion: 'v1',
    kind: 'Secret',
    type: 'Opaque',
    immutable: true,
    metadata: {
      name: driveMountSecretName(identity.runnerId),
      namespace,
      labels: { 'app.kubernetes.io/name': 'orbit-drive-mount' },
      annotations: {
        [OWNER_ANNOTATION]: identity.ownerId,
        [RUNNER_ANNOTATION]: identity.runnerId,
        [GENERATION_ANNOTATION]: String(identity.generation),
      },
    },
    data: {
      [BOOTSTRAP_KEY]: Buffer.from(credential, 'utf8').toString('base64'),
      [BOOTSTRAP_GENERATION_KEY]: Buffer.from(String(identity.generation), 'utf8').toString('base64'),
    },
  };
}

/** The generation a bootstrap Secret says it was issued for, or null when it says none. */
export function secretGeneration(secret: Secret): number | null {
  const said = secret.metadata.annotations?.[GENERATION_ANNOTATION];
  return said && /^[1-9][0-9]*$/.test(said) ? Number(said) : null;
}

/** The credential a bootstrap Secret carries, or null when it carries none. */
export function bootstrapCredentialOf(secret: Secret): string | null {
  const encoded = secret.data?.[BOOTSTRAP_KEY];
  if (!encoded) return null;
  const decoded = Buffer.from(encoded, 'base64').toString('utf8');
  return decoded.length > 0 ? decoded : null;
}

/** Options for `buildManagedPod`. */
export interface BuildManagedPodOptions {
  /**
   * Omit the root `private-volume-directories` (`init-volume`) initContainer when waking on a
   * volume already confirmed initialized (`volumeInitializedAt != null && attempt === 0`).
   */
  omitVolumeInit?: boolean;
  /**
   * The image every container runs: the profile's `runner.image` unless the owner's is its `runner.stableImage`
   * (an account without Beta updates, docs/runner-beta-updates-design.md §3). Any other is refused by the guard.
   */
  image?: string;
}

/** The fixed-name bare Pod of `identity.generation`, as runner-pod.yaml.example lays it out. */
export function buildManagedPod(
  identity: ManagedRunnerIdentity,
  pvcUid: string,
  profile: ManagedRunnerProfile,
  options: BuildManagedPodOptions = {},
): Pod {
  const runner = profile.runner;
  const image = options.image ?? runner.image;
  const stateMounts = [
    { name: 'user-state', mountPath: '/home/orbit' },
    { name: 'user-state', mountPath: '/tmp', subPath: TMP_SUBPATH },
  ];
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: {
      name: managedPodName(identity.runnerId),
      namespace: identity.namespace,
      finalizers: [MANAGED_STOP_REPORT_FINALIZER],
      labels: {
        'app.kubernetes.io/name': 'orbit-cloud-runner',
        'orbit-test-environment': profile.environmentId,
        // A mount's peer policy lets this Pod alone reach its sandbox by this label (sandbox-mount-direct.ts); the
        // admission guard keeps it the mapping's runner, and off every other Pod.
        [RUNNER_ANNOTATION]: identity.runnerId,
      },
      annotations: {
        [OWNER_ANNOTATION]: identity.ownerId,
        [RUNNER_ANNOTATION]: identity.runnerId,
        [GENERATION_ANNOTATION]: String(identity.generation),
        [PVC_UID_ANNOTATION]: pvcUid,
      },
    },
    spec: {
      restartPolicy: 'Never',
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      hostNetwork: false,
      hostPID: false,
      hostIPC: false,
      ...(runner.hostAliases ? { hostAliases: runner.hostAliases.map(({ ip, hostnames }) => ({ ip, hostnames: [...hostnames] })) } : {}),
      terminationGracePeriodSeconds: MANAGED_POD_TERMINATION_GRACE_SECONDS,
      securityContext: { seccompProfile: { type: 'RuntimeDefault' } },
      ...(options.omitVolumeInit
        ? {}
        : {
          initContainers: [
            {
              name: 'private-volume-directories',
              image,
              args: ['init-volume'],
              securityContext: {
                runAsUser: 0,
                runAsGroup: 0,
                runAsNonRoot: false,
                allowPrivilegeEscalation: false,
                readOnlyRootFilesystem: true,
                capabilities: { drop: ['ALL'], add: ['CHOWN', 'FOWNER', 'DAC_OVERRIDE'] },
              },
              resources: runner.resources.init,
              volumeMounts: stateMounts,
            },
          ],
        }),
      containers: [
        {
          name: 'runner',
          image,
          args: ['run'],
          securityContext: {
            runAsUser: 10001,
            runAsGroup: 10001,
            runAsNonRoot: true,
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ['ALL'] },
          },
          env: [
            { name: 'ORBIT_RUNNER_SERVER_URL', value: runner.serverUrl },
            { name: 'ORBIT_RUNNER_NAME', value: MANAGED_RUNNER_NAME },
            { name: 'ORBIT_RUNNER_MAX_CONCURRENT', value: String(runner.maxConcurrent) },
            { name: 'ORBIT_RUNNER_EXPECTED_ID', value: identity.runnerId },
            { name: CREDENTIAL_FILE_ENV, value: `${BOOTSTRAP_MOUNT}/${BOOTSTRAP_KEY}` },
            // Which instance this is, as the API server recorded it: never a value the manager or
            // the runner could get wrong for another Pod.
            { name: GENERATION_ENV, valueFrom: { fieldRef: { fieldPath: `metadata.annotations['${GENERATION_ANNOTATION}']` } } },
            { name: POD_UID_ENV, valueFrom: { fieldRef: { fieldPath: 'metadata.uid' } } },
          ],
          resources: runner.resources.runner,
          volumeMounts: [
            ...stateMounts,
            { name: 'bootstrap', mountPath: BOOTSTRAP_MOUNT, readOnly: true },
            // The plugin's plain per-runner directory; the drive's FUSE mount sits below it at drive/, and a
            // remount there reaches this container through HostToContainer.
            ...(profile.files ? [{ name: DRIVE_VOLUME, mountPath: DRIVE_MOUNT, mountPropagation: 'HostToContainer' }] : []),
          ],
        },
      ],
      volumes: [
        { name: 'user-state', persistentVolumeClaim: { claimName: managedPvcName(identity.runnerId) } },
        {
          name: 'bootstrap',
          // Readable by the runner's UID without fsGroup, whose recursive mode changes could widen
          // private ORBIT_HOME permissions — the example's reasoning for its enrollment Secret.
          secret: {
            secretName: managedSecretName(identity.runnerId),
            defaultMode: 0o444,
            items: [
              { key: BOOTSTRAP_KEY, path: BOOTSTRAP_KEY },
              { key: BOOTSTRAP_GENERATION_KEY, path: BOOTSTRAP_GENERATION_KEY },
            ],
          },
        },
        ...(profile.files ? [{ name: DRIVE_VOLUME, csi: { driver: DRIVE_CSI_DRIVER, volumeAttributes: { runnerId: identity.runnerId } } }] : []),
      ],
    },
  };
}

export const BLK_CSI_DRIVER = 'blk.orbit.dev';
/** The node plugin's own namespace, where it alone writes its daemon records. */
export const BLK_NAMESPACE = 'orbit-blk-system';
/** The record of the storage daemon that serves one generation's direct-attached volume (managed-runner-fencing.ts). */
export const storageDaemonRecordName = (runnerId: string, generation: number): string => `blk-${canonical(runnerId)}-${generation}`;

export function managedBlockAttributes(identity: ManagedRunnerIdentity, pvcUid: string) {
  return { runner: identity.runnerId, generation: String(identity.generation), pvcUid, claim: managedPvcName(identity.runnerId) };
}

export function isManagedVmPod(pod: Pod): boolean {
  return (pod.spec.volumes ?? []).some(v => (v.csi as { driver?: string } | undefined)?.driver === BLK_CSI_DRIVER);
}

/** The selection is per mapping; the old builder remains the runc template. */
export function buildManagedRunnerPod(
  identity: ManagedRunnerIdentity, pvcUid: string, profile: ManagedRunnerProfile,
  options: BuildManagedPodOptions & { vmShape?: boolean; volumeInitializedAt?: Date | null },
): Pod {
  return selectsVm(profile, options)
    ? buildManagedVmPod(identity, pvcUid, profile, options.volumeInitializedAt == null)
    : buildManagedPod(identity, pvcUid, profile, options);
}

/** The hardened VM Pod in the microVM contract, with only the inline socket volume attached. */
export function buildManagedVmPod(
  identity: ManagedRunnerIdentity, pvcUid: string, profile: ManagedRunnerProfile, format: boolean,
): Pod {
  const vm = profile.runner.vm;
  if (!vm?.enabled) throw new Error('VM runner profile is disabled');
  const base = buildManagedPod(identity, pvcUid, profile);
  const { guestBytes, podBytes } = vmMemory(profile);
  const { requests, limits } = profile.runner.resources.runner;
  const MiB = 2 ** 20;
  const memoryRequest = quantityUnits(requests.memory)!;
  const netRequest = Math.min(memoryRequest, 64 * MiB);
  const netLimit = 128 * MiB;
  const cpuRequest = quantityUnits(requests.cpu, 'milli')!;
  const cpuLimit = quantityUnits(limits.cpu, 'milli')!;
  const netCpu = Math.min(5, Math.floor(cpuRequest / 2));
  const netCpuLimit = Math.max(netCpu, Math.min(100, Math.floor(cpuLimit / 10)));
  const memory = (bytes: number) => bytes % 2 ** 30 === 0 ? `${bytes / 2 ** 30}Gi` : bytes % MiB === 0 ? `${bytes / MiB}Mi` : String(bytes);
  const cpu = (millis: number) => millis % 1000 === 0 ? String(millis / 1000) : `${millis}m`;
  const security = { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } };
  const vmMount = { name: 'vm', mountPath: '/run/vm' };
  const vmmEnv = (base.spec.containers as Array<{ env: unknown[] }>)[0].env;
  const bootstrap = base.spec.volumes!.find(v => v.name === 'bootstrap')!;
  const secret = bootstrap.secret as { secretName: string; items: unknown[] };
  secret.secretName = managedVmSecretName(identity.runnerId, identity.generation);
  secret.items.push({ key: 'drive-token', path: 'drive-token' });
  return {
    ...base,
    spec: {
      restartPolicy: 'Never',
      terminationGracePeriodSeconds: MANAGED_POD_TERMINATION_GRACE_SECONDS,
      automountServiceAccountToken: false, enableServiceLinks: false, dnsPolicy: 'ClusterFirst',
      ...(base.spec.hostAliases ? { hostAliases: base.spec.hostAliases } : {}),
      nodeSelector: vm.nodeSelector,
      tolerations: vm.tolerations,
      securityContext: {
        runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001,
        supplementalGroups: [vm.kvmGid], seccompProfile: { type: 'RuntimeDefault' },
      },
      initContainers: [{
        name: 'net', image: vm.image, imagePullPolicy: 'IfNotPresent', restartPolicy: 'Always',
        command: ['passt'],
        args: ['--vhost-user', '--foreground', '--quiet', '--ipv4-only', '--socket', '/run/vm/passt.sock',
          '--address', '10.0.2.15', '--netmask', '24', '--gateway', '10.0.2.2', '--no-map-gw',
          '--tcp-ports', 'none', '--udp-ports', 'none', '--no-dhcp', '--no-dhcpv6', '--no-ndp',
          '--no-ra', '--dns-forward', '10.0.2.3', '--one-off'],
        securityContext: {
          ...security,
          seccompProfile: { type: 'Localhost', localhostProfile: 'profiles/orbit-win-passt.json' },
          appArmorProfile: { type: 'Localhost', localhostProfile: 'orbit-win-passt' },
        },
        resources: { requests: { cpu: cpu(netCpu), memory: memory(netRequest) }, limits: { cpu: cpu(netCpuLimit), memory: memory(netLimit) } },
        volumeMounts: [vmMount],
      }],
      containers: [{
        name: 'vmm', image: vm.image, imagePullPolicy: 'IfNotPresent',
        securityContext: security,
        env: [
          ...vmmEnv,
          { name: 'ORBIT_RUNNER', value: '1' },
          { name: 'ORBIT_FORMAT', value: format ? '1' : '0' },
          { name: 'VCPUS', value: String(Math.ceil(cpuLimit / 1000)) },
          { name: 'MEM', value: String(guestBytes) },
        ],
        resources: {
          requests: { cpu: cpu(cpuRequest - netCpu), memory: memory(memoryRequest - netRequest), 'ephemeral-storage': storageQuantity(VM_SCRATCH_BYTES), [vm.kvmResourceName]: '1' },
          limits: { cpu: cpu(cpuLimit - netCpuLimit), memory: memory(podBytes - netLimit), 'ephemeral-storage': storageQuantity(VM_SCRATCH_BYTES), [vm.kvmResourceName]: '1' },
        },
        volumeMounts: [vmMount, { name: 'bootstrap', mountPath: BOOTSTRAP_MOUNT, readOnly: true },
          { name: 'scratch', mountPath: '/scratch' }, { name: 'blk', mountPath: '/run/orbit-blk', readOnly: true }],
      }],
      volumes: [
        bootstrap,
        { name: 'vm', emptyDir: { medium: 'Memory', sizeLimit: '16Mi' } },
        { name: 'scratch', emptyDir: { sizeLimit: storageQuantity(VM_SCRATCH_BYTES) } },
        { name: 'blk', csi: { driver: BLK_CSI_DRIVER, readOnly: true, volumeAttributes: managedBlockAttributes(identity, pvcUid) } },
      ],
    },
  };
}

const sameList = (a: readonly string[] | undefined, b: readonly string[]) =>
  !!a && a.length === b.length && a.every((value, i) => value === b[i]);

function annotationProblem(kind: string, meta: { annotations?: Record<string, string> }, identity: ManagedRunnerIdentity): string | null {
  const said = meta.annotations ?? {};
  if (said[OWNER_ANNOTATION] !== identity.ownerId) return `${kind} names another owner (or none)`;
  if (said[RUNNER_ANNOTATION] !== identity.runnerId) return `${kind} names another runner (or none)`;
  return null;
}

/** Whether `className` is the profile's active storage class or one of its declared `previousClassNames`. */
function isAcceptedStorageClass(className: string | undefined, profile: ManagedRunnerProfile): boolean {
  if (!className) return false;
  return className === profile.storage.className
    || (profile.storage.previousClassNames?.includes(className) ?? false);
}

/**
 * Why the PVC found under the mapping's name is not the mapping's data volume, or null when it is.
 * A recorded UID must match exactly: a recreated claim under the same name is a different disk.
 */
export function pvcIdentityProblem(
  pvc: PersistentVolumeClaim,
  identity: ManagedRunnerIdentity,
  profile: ManagedRunnerProfile,
  recordedUid: string | null,
): string | null {
  if (recordedUid && pvc.metadata.uid !== recordedUid) return 'the PVC under this name has a different UID from the one recorded';
  const annotated = annotationProblem('the PVC', pvc.metadata, identity);
  if (annotated) return annotated;
  if ((pvc.metadata.ownerReferences ?? []).length > 0) return 'the PVC has an owner reference; a data volume is owned by no compute object';
  if (!isAcceptedStorageClass(pvc.spec.storageClassName, profile)) return 'the PVC uses another storage class';
  if (!sameList(pvc.spec.accessModes, ['ReadWriteOnce'])) return 'the PVC has other access modes than ReadWriteOnce';
  if ((pvc.spec.volumeMode ?? 'Filesystem') !== 'Filesystem') return 'the PVC is not a Filesystem volume';
  return null;
}

/** Why the PV a bound claim names is not that claim's recorded volume, or null when it is. */
export function pvIdentityProblem(
  pv: PersistentVolume,
  pvcUid: string,
  profile: ManagedRunnerProfile,
  recorded: { pvUid: string | null; volumeHandle: string | null },
): string | null {
  if (pv.spec.claimRef?.uid !== pvcUid) return 'the PV is bound to another claim';
  if (!isAcceptedStorageClass(pv.spec.storageClassName, profile)) return 'the PV belongs to another storage class';
  const handle = pv.spec.csi?.volumeHandle;
  if (!handle) return 'the PV has no CSI volume handle';
  if (recorded.pvUid && pv.metadata.uid !== recorded.pvUid) return 'the PV has a different UID from the one recorded';
  if (recorded.volumeHandle && handle !== recorded.volumeHandle) return 'the PV has a different volume handle from the one recorded';
  return null;
}

/** Why a credential Secret is not the mapping generation's: the bootstrap Secret, or (`kind`) the mount Secret. */
export function secretIdentityProblem(secret: Secret, identity: ManagedRunnerIdentity, kind = 'the bootstrap Secret'): string | null {
  const annotated = annotationProblem(kind, secret.metadata, identity);
  if (annotated) return annotated;
  if (secret.metadata.annotations?.[GENERATION_ANNOTATION] !== String(identity.generation)) {
    return `${kind} is for another generation`;
  }
  if (!bootstrapCredentialOf(secret)) return `${kind} carries no credential`;
  return null;
}

export function podIdentityProblem(pod: Pod, identity: ManagedRunnerIdentity, pvcUid: string): string | null {
  const annotated = annotationProblem('the Pod', pod.metadata, identity);
  if (annotated) return annotated;
  const said = pod.metadata.annotations ?? {};
  if (said[GENERATION_ANNOTATION] !== String(identity.generation)) return 'the Pod is of another generation';
  if (said[PVC_UID_ANNOTATION] !== pvcUid) return 'the Pod was authorized for another PVC';
  if (isManagedVmPod(pod)) {
    const volumes = pod.spec.volumes ?? [];
    const blocks = volumes.filter(v => (v.csi as { driver?: string } | undefined)?.driver === BLK_CSI_DRIVER);
    const attributes = (blocks[0]?.csi as { volumeAttributes?: Record<string, string> } | undefined)?.volumeAttributes;
    const expected = managedBlockAttributes(identity, pvcUid);
    if (blocks.length !== 1 || volumes.some(v => v.persistentVolumeClaim) || !attributes
        || Object.keys(attributes).length !== Object.keys(expected).length
        || Object.entries(expected).some(([key, value]) => attributes[key] !== value)) return 'the VM Pod names another volume';
    return null;
  }
  const claims = (pod.spec.volumes ?? []).flatMap((v) => (v.persistentVolumeClaim ? [v.persistentVolumeClaim.claimName] : []));
  if (!sameList(claims, [managedPvcName(identity.runnerId)])) return "the Pod mounts another claim than the mapping's data volume";
  return null;
}

/** Whether a Pod has finished: its containers ran and stopped, and it will not start again. */
export function podTerminated(pod: Pod): boolean {
  return pod.status?.phase === 'Succeeded' || pod.status?.phase === 'Failed';
}

/** Whether the manager's stop-report finalizer is on the Pod: then the object goes only once the manager takes it off. */
export function podHeldForStopReport(pod: Pod): boolean {
  return (pod.metadata.finalizers ?? []).includes(MANAGED_STOP_REPORT_FINALIZER);
}

/**
 * Whether the kubelet says nothing of this Pod runs any more, so no further report of its stop will come: no container
 * running, and the Pod terminal (Succeeded or Failed) or at least one container reported terminated. A node that
 * rebooted under the Pod reports its containers so (exit 255, reason Unknown). A Pod the control plane made terminal
 * for a node it cannot reach (PodGC, the taint manager) is not one: its node has said nothing, and may still be
 * writing to the volume.
 */
export function podCannotReport(pod: Pod): boolean {
  if (markedByControlPlane(pod)) return false;
  const states = [...(pod.status?.initContainerStatuses ?? []), ...(pod.status?.containerStatuses ?? [])].map((c) => c.state);
  if (states.some((state) => state?.running)) return false;
  return podTerminated(pod) || states.some((state) => state?.terminated);
}

/**
 * Whether the backstop may take the stop-report finalizer off this Pod at `now`: held by it, deleted, its containers
 * unable to report (`podCannotReport`), and past its deletion stamp by MANAGED_STOP_REPORT_RELEASE_GRACE_SECONDS.
 * A runner still alive keeps the finalizer, however long ago it was deleted, until its kubelet reports the stop.
 */
export function stopReportAbandoned(pod: Pod, now: Date): boolean {
  const deletedAt = pod.metadata.deletionTimestamp ? Date.parse(pod.metadata.deletionTimestamp) : NaN;
  if (!podHeldForStopReport(pod) || !Number.isFinite(deletedAt)) return false;
  return now.getTime() - deletedAt >= MANAGED_STOP_REPORT_RELEASE_GRACE_SECONDS * 1000 && podCannotReport(pod);
}

/**
 * The reasons of a DisruptionTarget condition the control plane writes for a node it cannot reach
 * or has been told is out of service — PodGC and the taint manager. A Pod they made terminal was
 * declared stopped on its node's behalf, which is exactly when its processes cannot be vouched for.
 */
const CONTROL_PLANE_DISRUPTIONS: ReadonlySet<string> = new Set(['DeletionByPodGC', 'DeletionByTaintManager']);

/** Whether the control plane made the Pod terminal on its node's behalf (a DisruptionTarget of CONTROL_PLANE_DISRUPTIONS). */
function markedByControlPlane(pod: Pod): boolean {
  return (pod.status?.conditions ?? []).some(
    (c) => c.type === 'DisruptionTarget' && c.status === 'True' && CONTROL_PLANE_DISRUPTIONS.has(c.reason ?? ''),
  );
}

function declaredContainers(pod: Pod, key: 'initContainers' | 'containers'): string[] {
  const list = pod.spec[key];
  return Array.isArray(list) ? list.map((c) => (c as { name?: unknown }).name).filter((n): n is string => typeof n === 'string') : [];
}

/**
 * Whether the kubelet reported this Pod stopped (docs/managed-runner-design.md, "Single Pod and
 * single writer protection"): a terminal phase, a report for every container the Pod declares —
 * each terminated, or still waiting because it never started — at least one of them terminated, and
 * no sign that the control plane made the Pod terminal for an unreachable node. Container states
 * are written by the kubelet alone. This is half of a stop proof; the Pod object's deletion and the
 * volume's detachment are the rest.
 */
export function podStopConfirmed(pod: Pod): boolean {
  if (!podTerminated(pod)) return false;
  const status = pod.status ?? {};
  if (markedByControlPlane(pod)) return false;
  const declared = [...declaredContainers(pod, 'initContainers'), ...declaredContainers(pod, 'containers')];
  const reported = new Map([...(status.initContainerStatuses ?? []), ...(status.containerStatuses ?? [])].map((c) => [c.name, c.state]));
  if (declared.length === 0) return false;
  let terminated = 0;
  for (const name of declared) {
    const state = reported.get(name);
    if (!state || state.running) return false;
    if (state.terminated) terminated += 1;
    else if (!state.waiting) return false;
  }
  return terminated > 0;
}
