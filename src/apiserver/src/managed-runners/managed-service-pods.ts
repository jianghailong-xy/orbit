import type { NetworkPolicy, Pod } from './kube-client';
import { SERVICE_NAMESPACE, type ManagedRunnerSandboxProfile } from './managed-runner-profile';
import {
  SANDBOX_DEPLOYMENT_LABEL,
  SANDBOX_INIT,
  SANDBOX_INSTALL_COMMAND,
  SANDBOX_POD_LABEL,
  SANDBOX_PROBE_TARGETS_ENV,
  SANDBOX_RUN_VOLUME_MOUNT,
  SANDBOX_SERVE_COMMAND,
  SANDBOX_TERMINATION_GRACE_SECONDS,
  SANDBOX_UNPACK_BIN_MOUNT,
  SANDBOX_UNPACK_BIN_SIZE_LIMIT,
  SANDBOX_UNPACK_VOLUME_MOUNT,
  canonicalCpu,
  canonicalMiB,
  sandboxImagePullRef,
} from './managed-sandbox-pods';
import { PREVIEW_EDGE_LABELS, PREVIEW_INGRESS_PORT } from './sandbox-preview';
import type { ServiceFill, ServiceVolume } from './service-components';
import type { ServiceFolder } from './service-folders';
import { sandboxSizes, scaledCpuMillis, scaledMemoryMiB } from './sandbox-sizes';

/**
 * The Pod shapes and expose NetworkPolicy of `orbit-cloud-services` (docs/cloud-services-design.md
 * §1, §3.3, §3.4, §4.2; milestone S1). Built deterministically from a `ManagedService` row and the
 * profile, and rebuilt inside `decideServicePodAdmission` (`managed-runner-admission.ts`) so the
 * manager and admission webhook can never disagree.
 *
 *   PVC   svc-<id>          single chrooted PVC per service (C6); svc-<id>-r<n> is its clone from before release n, and
 *                           svc-<id>-b<n> one made for a backup, a restore test or a restore
 *   Pod   svc-<id>-unpack   copies a public OCI image by digest onto the PVC (no image entrypoint runs)
 *   Pod   svc-<id>-run      runs `orbit-sandbox-base` (`/.orbit/init serve`) under gVisor with no secrets
 *                           in `spec.containers[].env`, `envFrom`, or `volumes`; secrets arrive only in
 *                           supervisor RAM over `pods/exec` (`/.orbit/init ctl configure-service`) stdin.
 *
 *   Pod   svc-<id>-backup   copies a clone of the volume to the storage outside the cluster, or a copy back (§9.8). It
 *                           runs none of the app's code, and holds no key of the storage
 *
 * Every run Pod carries `orbit.dev/sandbox-pod: run` alongside `orbit.dev/service-pod: run` so
 * `orbit-preview-edge-lockdown` (§3.3) dials TCP 7421 using the same Pod selector in both namespaces.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ServicePodKind = 'unpack' | 'copy' | 'run' | 'backup';

export const SERVICE_APP_LABEL_VALUE = 'orbit-service';
export const SERVICE_ID_LABEL = 'orbit.dev/service';
export const SERVICE_POD_LABEL = 'orbit.dev/service-pod';
export const SERVICE_COPY_CONTAINER = 'copier';
export const SERVICE_EXPORT_COMMAND = [SANDBOX_INIT, 'service-export'] as const;
export const SERVICE_RUN_CONTAINER = 'service';
/** Reads one job from stdin, and asks over the same stream for a signed URL for each object (src/sandbox-init/service_backup.go). */
export const SERVICE_BACKUP_COMMAND: readonly string[] = Object.freeze([SANDBOX_INIT, 'service-backup']);

/** The same for the database's log, in the run Pod (src/sandbox-init/service_wal.go). */
export const SERVICE_LOG_COLLECT_COMMAND: readonly string[] = Object.freeze([SANDBOX_INIT, 'service-wal']);

/**
 * The `pods/exec` commands admitted into a hosted service run Pod (docs/cloud-services-design.md §3.4, §4.2):
 *   - `/.orbit/init ctl configure-service`: streams the start spec and decrypted secrets over stdin into RAM.
 *   - `/.orbit/init ctl service-logs ...`: reads bounded, redacted log segments from the supervisor ring buffer.
 *   - `/.orbit/init ctl status`: reads the supervisor's state, the health of the service process included.
 *   - `/.orbit/init service-wal`: sends the database's log to the backups. It reads one job from stdin.
 */
export const SERVICE_CONFIGURE_COMMAND: readonly string[] = Object.freeze([
  SANDBOX_INIT,
  'ctl',
  'configure-service',
]);

export const SERVICE_LOGS_COMMAND_PREFIX: readonly string[] = Object.freeze([
  SANDBOX_INIT,
  'ctl',
  'service-logs',
]);

export const SERVICE_STATUS_COMMAND: readonly string[] = Object.freeze([
  SANDBOX_INIT,
  'ctl',
  'status',
]);

/**
 * Validates that an exec argv is strictly
 * `/.orbit/init ctl service-logs [--component NAME] [--offset N | --tail N | --tail-bytes N] [--limit N]`.
 * Refuses any extra positional argument, shell metacharacter, unknown flag, duplicate mode, or out-of-range integer.
 */
export function isValidServiceLogsCommand(argv: unknown): boolean {
  if (!Array.isArray(argv) || argv.length < SERVICE_LOGS_COMMAND_PREFIX.length || argv.length > SERVICE_LOGS_COMMAND_PREFIX.length + 6) {
    return false;
  }
  if (!SERVICE_LOGS_COMMAND_PREFIX.every((part, i) => argv[i] === part)) return false;
  let modes = 0;
  let limits = 0;
  let from = SERVICE_LOGS_COMMAND_PREFIX.length;
  if (argv[from] === '--component') {
    if (typeof argv[from + 1] !== 'string' || !/^[a-z][a-z0-9-]{0,30}$/.test(argv[from + 1] as string)) return false;
    from += 2;
  }
  for (let i = from; i < argv.length; i++) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (typeof flag !== 'string' || typeof value !== 'string' || !/^\d{1,12}$/.test(value)) return false;
    const n = Number(value);
    if (!Number.isSafeInteger(n)) return false;
    if (flag === '--offset') {
      if (n < 0) return false;
      modes++;
    } else if (flag === '--tail' || flag === '--tail-bytes') {
      if (n <= 0) return false;
      modes++;
    } else if (flag === '--limit') {
      if (n <= 0 || n > 4 * 1024 * 1024) return false;
      limits++;
    } else {
      return false;
    }
    i++;
  }
  return modes <= 1 && limits <= 1;
}

export function servicePvcName(serviceId: string): string {
  return `svc-${serviceId}`;
}

/** The clone of a service's volume made before a release is deployed. A return makes it the working volume. */
export function serviceSnapshotPvcName(serviceId: string, sequence: number): string {
  return `${servicePvcName(serviceId)}-r${sequence}`;
}

/** A volume made for a backup job. A restore makes it the working volume. */
export function serviceBackupPvcName(serviceId: string, count: number): string {
  return `${servicePvcName(serviceId)}-b${count}`;
}

export function isServicePvcName(serviceId: string, name: string): boolean {
  const own = servicePvcName(serviceId);
  return name === own || (name.startsWith(own) && /^-[rb][1-9]\d{0,8}$/.test(name.slice(own.length)));
}

const folderArgs = (folders: ServiceFolder[]): string[] => folders.flatMap(({ name, path }) => ['--folder', `${name}=${path}`]);

/** One that only the image declares is left out where it cannot be kept, and does not fail the release. */
const fillFolderArgs = (folders: ServiceFolder[]): string[] =>
  folders.flatMap(({ name, path, fromImage }) => [fromImage ? '--image-folder' : '--folder', `${name}=${path}`]);

/** What tells the supervisor where one component's files go, which ones they replace, which stay, and its folders. */
function fillArgs(fill: ServiceFill): string[] {
  return [
    '--root', fill.rootDir,
    ...(fill.previousRootDir ? ['--previous-root', fill.previousRootDir] : []),
    ...fill.keepRoots.flatMap((root) => ['--keep-root', root]),
    ...fillFolderArgs(fill.folders),
  ];
}

/** The copier's command. `dropPrevious`: the second try, when the new files did not fit beside the ones they replace. */
export function serviceImportCommand(fill: ServiceFill, dropPrevious = false): string[] {
  return [SANDBOX_INIT, 'import-release', ...fillArgs(fill), ...(dropPrevious ? ['--drop-previous'] : [])];
}

export function serviceUnpackPodName(serviceId: string): string {
  return `svc-${serviceId}-unpack`;
}

export function serviceCopyPodName(serviceId: string): string {
  return `svc-${serviceId}-copy`;
}

export function serviceRunPodName(serviceId: string): string {
  return `svc-${serviceId}-run`;
}

export function serviceBackupPodName(serviceId: string): string {
  return `svc-${serviceId}-backup`;
}

/** Which service Pod a name is, or null for any name no service Pod has. */
export function servicePodOfName(name: string | undefined): { kind: ServicePodKind; id: string } | null {
  const match = /^svc-([0-9a-f-]{36})-(unpack|copy|run|backup)$/.exec(name ?? '');
  if (!match || !UUID.test(match[1])) return null;
  return { kind: match[2] as ServicePodKind, id: match[1] };
}

export function serviceExposePolicyName(serviceId: string): string {
  return `expose-${serviceId}`;
}

/** The service id an expose policy names, or null for any other policy name (including `sandbox-egress`). */
export function serviceOfExposePolicy(name: string | undefined): string | null {
  const match = /^expose-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/.exec(name ?? '');
  return match ? match[1] : null;
}

/** What a service Pod is built from: identity, volume, components, and reservation. */
export interface ServicePodRow extends ServiceVolume {
  id: string;
  deploymentId: string;
  reservedCpu: number;
  reservedMemoryMiB: number;
  reservedEphemeralMiB: number;
}

type Resources = Record<'cpu' | 'memory' | 'ephemeral-storage', string>;
type RequestsAndLimits = { requests: Resources; limits: Resources };

function rowResources(row: ServicePodRow, sandbox: ManagedRunnerSandboxProfile): RequestsAndLimits {
  const sizes = sandboxSizes(sandbox);
  const memoryRequest = canonicalMiB(scaledMemoryMiB(row.reservedMemoryMiB, sizes.memoryRequestFactor));
  const memoryLimit = canonicalMiB(row.reservedMemoryMiB);
  const ephemeral = canonicalMiB(row.reservedEphemeralMiB);
  return {
    requests: {
      cpu: canonicalCpu(scaledCpuMillis(row.reservedCpu, sizes.cpuRequestFactor)),
      memory: memoryRequest,
      'ephemeral-storage': ephemeral,
    },
    limits: {
      cpu: canonicalCpu(scaledCpuMillis(row.reservedCpu, sizes.cpuLimitFactor)),
      memory: memoryLimit,
      'ephemeral-storage': ephemeral,
    },
  };
}

function labels(deploymentId: string, kind: ServicePodKind, serviceId: string): Record<string, string> {
  return {
    'app.kubernetes.io/name': SERVICE_APP_LABEL_VALUE,
    [SANDBOX_DEPLOYMENT_LABEL]: deploymentId,
    [SERVICE_ID_LABEL]: serviceId,
    [SERVICE_POD_LABEL]: kind,
    [SANDBOX_POD_LABEL]: kind,
  };
}

function commonSpec(sandbox: ManagedRunnerSandboxProfile) {
  return {
    runtimeClassName: sandbox.runtimeClass,
    restartPolicy: 'Never',
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    dnsPolicy: 'None',
    dnsConfig: { nameservers: [...sandbox.sandboxResolvers] },
  };
}

function container(
  name: string,
  image: string,
  command: readonly string[],
  resources: RequestsAndLimits,
  extra: Record<string, unknown>,
) {
  return {
    name,
    image,
    imagePullPolicy: 'IfNotPresent',
    command: [...command],
    ...extra,
    resources: { requests: { ...resources.requests }, limits: { ...resources.limits } },
  };
}

function pod(name: string, namespace: string, podLabels: Record<string, string>, spec: Record<string, unknown>): Pod {
  return { apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace, labels: podLabels }, spec };
}

/** The service unpack Pod: copies one component's public OCI image by digest onto the volume without running image code. */
export function buildServiceUnpackPod(
  row: ServicePodRow,
  sandbox: ManagedRunnerSandboxProfile,
  namespace: string = SERVICE_NAMESPACE,
): Pod {
  const fill = row.next;
  if (!fill?.imageRef || !fill.imageDigest) {
    throw new Error(`service ${row.id} has no image ref and digest to unpack`);
  }
  const resources = rowResources(row, sandbox);
  const asRoot = { runAsUser: 0, runAsGroup: 0, privileged: false };
  return pod(serviceUnpackPodName(row.id), namespace, labels(row.deploymentId, 'unpack', row.id), {
    ...commonSpec(sandbox),
    initContainers: [container('orbit-init', sandbox.baseImage, SANDBOX_INSTALL_COMMAND, resources, {
      securityContext: { ...asRoot, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true },
      volumeMounts: [{ name: 'orbit-bin', mountPath: SANDBOX_UNPACK_BIN_MOUNT }],
    })],
    containers: [container('unpack', sandboxImagePullRef(fill.imageRef, fill.imageDigest), [`${SANDBOX_UNPACK_BIN_MOUNT}/init`, 'unpack-release', ...fillArgs(fill)], resources, {
      securityContext: { ...asRoot, allowPrivilegeEscalation: false },
      volumeMounts: [
        { name: 'data', mountPath: SANDBOX_UNPACK_VOLUME_MOUNT },
        { name: 'orbit-bin', mountPath: SANDBOX_UNPACK_BIN_MOUNT, readOnly: true },
      ],
    })],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: row.pvcName } },
      { name: 'orbit-bin', emptyDir: { sizeLimit: SANDBOX_UNPACK_BIN_SIZE_LIMIT } },
    ],
  });
}

/** Destination only. The source namespace streams the archive through the manager. */
export function buildServiceCopyPod(
  row: ServicePodRow,
  sandbox: ManagedRunnerSandboxProfile,
  namespace: string = SERVICE_NAMESPACE,
): Pod {
  return pod(serviceCopyPodName(row.id), namespace, labels(row.deploymentId, 'copy', row.id), {
    ...commonSpec(sandbox),
    containers: [container(SERVICE_COPY_CONTAINER, sandbox.baseImage, [SANDBOX_INIT, 'service-copy-wait'], rowResources(row, sandbox), {
      securityContext: { runAsUser: 0, runAsGroup: 0, privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true },
      volumeMounts: [{ name: 'data', mountPath: SANDBOX_UNPACK_VOLUME_MOUNT }],
    })],
    volumes: [{ name: 'data', persistentVolumeClaim: { claimName: row.pvcName } }],
  });
}

export interface ServiceBackupPodRow {
  id: string;
  deploymentId: string;
  backupPodClaim: string;
  backupPodWrites: boolean;
}

/** The same for an app of any size: restic reads and sends the data in small parts. */
const BACKUP_RESOURCES: RequestsAndLimits = {
  requests: { cpu: '250m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
  limits: { cpu: '1', memory: '1Gi', 'ephemeral-storage': '1Gi' },
};

/** The backup Pod. It can write to its volume only when that is one a restore fills. */
export function buildServiceBackupPod(
  row: ServiceBackupPodRow,
  sandbox: ManagedRunnerSandboxProfile,
  namespace: string = SERVICE_NAMESPACE,
): Pod {
  return pod(serviceBackupPodName(row.id), namespace, labels(row.deploymentId, 'backup', row.id), {
    ...commonSpec(sandbox),
    containers: [container(SERVICE_COPY_CONTAINER, sandbox.baseImage, [SANDBOX_INIT, 'service-copy-wait'], BACKUP_RESOURCES, {
      securityContext: { runAsUser: 0, runAsGroup: 0, privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true },
      volumeMounts: [
        { name: 'data', mountPath: SANDBOX_UNPACK_VOLUME_MOUNT, ...(row.backupPodWrites ? {} : { readOnly: true }) },
        { name: 'tmp', mountPath: '/tmp' },
      ],
    })],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: row.backupPodClaim } },
      { name: 'tmp', emptyDir: { sizeLimit: '1Gi' } },
    ],
  });
}

/**
 * The service run Pod: `orbit-sandbox-base` under gVisor with read-only root, CAP_SYS_ADMIN only, and
 * the service's volume mounted at `/.orbit/vol`. Never carries service secrets, `envFrom`, or Kubernetes `Secret` volumes.
 */
export function buildServiceRunPod(
  row: ServicePodRow,
  sandbox: ManagedRunnerSandboxProfile,
  namespace: string = SERVICE_NAMESPACE,
): Pod {
  return pod(serviceRunPodName(row.id), namespace, labels(row.deploymentId, 'run', row.id), {
    ...commonSpec(sandbox),
    terminationGracePeriodSeconds: SANDBOX_TERMINATION_GRACE_SECONDS,
    containers: [container(SERVICE_RUN_CONTAINER, sandbox.baseImage, [
      ...SANDBOX_SERVE_COMMAND,
      ...row.components.flatMap(({ name, rootDir, folders }) => ['--component', name, '--root', rootDir, ...folderArgs(folders)]),
    ], rowResources(row, sandbox), {
      readinessProbe: {
        exec: { command: [SANDBOX_INIT, 'ctl', 'service-ready'] },
        periodSeconds: 2,
        timeoutSeconds: 1,
        successThreshold: 1,
        failureThreshold: 3,
      },
      env: [{ name: SANDBOX_PROBE_TARGETS_ENV, value: sandbox.sandboxProbeTargets.join(',') }],
      securityContext: {
        runAsUser: 0,
        runAsGroup: 0,
        privileged: false,
        allowPrivilegeEscalation: true,
        readOnlyRootFilesystem: true,
        capabilities: { add: ['SYS_ADMIN'] },
      },
      volumeMounts: [{ name: 'data', mountPath: SANDBOX_RUN_VOLUME_MOUNT }],
    })],
    volumes: [{ name: 'data', persistentVolumeClaim: { claimName: row.pvcName } }],
  });
}

export interface ServiceExposePeer {
  namespace: string;
  deploymentId: string;
  serviceId: string;
  runPodUid: string;
  edgeNamespace: string;
}

/** The service's expose NetworkPolicy (§3.3): TCP 7421 of the run Pod, from `orbit-preview-edge` alone. */
export function buildServiceExposePolicy(peer: ServiceExposePeer): NetworkPolicy {
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: {
      name: serviceExposePolicyName(peer.serviceId),
      namespace: peer.namespace,
      labels: {
        'app.kubernetes.io/name': SERVICE_APP_LABEL_VALUE,
        [SANDBOX_DEPLOYMENT_LABEL]: peer.deploymentId,
        [SERVICE_ID_LABEL]: peer.serviceId,
      },
      ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: serviceRunPodName(peer.serviceId), uid: peer.runPodUid }],
    },
    spec: {
      podSelector: { matchLabels: { [SERVICE_ID_LABEL]: peer.serviceId, [SANDBOX_POD_LABEL]: 'run' } },
      policyTypes: ['Ingress'],
      ingress: [
        {
          from: [
            {
              namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': peer.edgeNamespace } },
              podSelector: { matchLabels: { ...PREVIEW_EDGE_LABELS } },
            },
          ],
          ports: [{ protocol: 'TCP', port: PREVIEW_INGRESS_PORT }],
        },
      ],
    },
  };
}
