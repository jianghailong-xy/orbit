import type { AndroidConfig, AndroidProfileName } from './android-sandbox-profile';
import type { Pod } from './kube-client';
import { WINDOWS_BASE_CORES, windowsCoresOf, windowsDefaultCores, windowsProfiles, windowsSizes, type WindowsConfig, type WindowsCores, type WindowsProfileName } from './windows-sandbox-profile';
import { SANDBOX_CLUSTER_DNS_DEFAULT, type ManagedRunnerProfile, type ManagedRunnerSandboxProfile } from './managed-runner-profile';
import { sandboxSizes, scaledCpuMillis, scaledMemoryMiB } from './sandbox-sizes';

/**
 * The three Pod shapes of `orbit-cloud-sandboxes` (docs/sandbox-design.md §3, §4.1, §4.3), built from a
 * `ManagedSandbox` row and the profile. The manager creates exactly these, and the admission webhook
 * (managed-runner-admission.ts, `decideSandboxPodAdmission`) rebuilds the one a request names from the row and refuses
 * any Pod that differs from it, so the two can never disagree about what a sandbox Pod is.
 *
 *   PVC     sandbox-<id>            the sandbox's whole filesystem (§4.2)
 *   Pod     sandbox-<id>-unpack     copies the image onto the PVC once: Orbit's static copier, never image code
 *   Pod     sandbox-<id>-run        every run: `orbit-sandbox-base`, the PVC whole, a read-only root, CAP_SYS_ADMIN
 *   Pod     sandbox-canary-<uuid>   the readiness canary (§3): no volume, no capability, a short deadline
 *
 * What every shape has (§4.1): the profile's gVisor RuntimeClass; `restartPolicy: Never`; no service-account token;
 * `enableServiceLinks: false`; `dnsPolicy: None` with the profile's public resolvers; requests and limits on every
 * container (init containers included), so the namespace's ResourceQuota admits it. A sandbox's unpack and run Pods
 * request exactly the row's reservation, with memory and ephemeral limits equal to it and a CPU limit above it
 * (`rowResources`). None has a host path, a host namespace, a privileged container, an ephemeral container, an
 * annotation, a finalizer or an owner.
 *
 * `orbit-sandbox-init` (T4) is the one program these Pods run, under these argv:
 *   /.orbit/init install /orbit-bin/init                 the unpack Pod's init container: copy itself to the emptyDir
 *   /orbit-bin/init unpack --to /target/rootfs           the unpack Pod: copy `/` onto the PVC (§4.3)
 *   /.orbit/init serve                                   the run Pod's PID 1: mounts, egress proof, commands
 *   /.orbit/init canary                                  the canary: refused at every probe target, resolvers reached
 * and reads the profile's lists from SANDBOX_PROBE_TARGETS_ENV and SANDBOX_RESOLVERS_ENV (comma-separated). The
 * canary's probe targets are the profile's and the cluster's DNS service (`sandboxCanaryTargets`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type SandboxPodKind = 'unpack' | 'run' | 'canary';

/** The label every sandbox Pod carries, with the kind of Pod it is. */
export const SANDBOX_POD_LABEL = 'orbit.dev/sandbox-pod';
/** The sandbox a Pod belongs to (not on the canary). */
export const SANDBOX_ID_LABEL = 'orbit.dev/sandbox';
/** The deployment whose sweep owns the object (§6): the profile's `environmentId`. */
export const SANDBOX_DEPLOYMENT_LABEL = 'orbit.dev/deployment';
export const SANDBOX_APP_LABEL_VALUE = 'orbit-sandbox';

/** Where the run Pod mounts the PVC whole (S16), and where the unpack Pod mounts it. */
export const SANDBOX_RUN_VOLUME_MOUNT = '/.orbit/vol';
export const SANDBOX_UNPACK_VOLUME_MOUNT = '/target';
/** The unpack Pod's emptyDir, which carries the copier from `orbit-sandbox-base` into the requested image. */
export const SANDBOX_UNPACK_BIN_MOUNT = '/orbit-bin';

export const SANDBOX_INIT = '/.orbit/init';
export const SANDBOX_INSTALL_COMMAND: readonly string[] = Object.freeze([SANDBOX_INIT, 'install', `${SANDBOX_UNPACK_BIN_MOUNT}/init`]);
/** The unpack Pod's pinned command (§4.3): the image's own entrypoint and command never run. */
export const SANDBOX_UNPACK_COMMAND: readonly string[] = Object.freeze([`${SANDBOX_UNPACK_BIN_MOUNT}/init`, 'unpack', '--to', `${SANDBOX_UNPACK_VOLUME_MOUNT}/rootfs`]);
export const SANDBOX_SERVE_COMMAND: readonly string[] = Object.freeze([SANDBOX_INIT, 'serve']);
export const SANDBOX_CANARY_COMMAND: readonly string[] = Object.freeze([SANDBOX_INIT, 'canary']);

/** The `host:port` pairs inside the refused ranges a Pod must be refused at before it serves (§4.3, §4.4). */
export const SANDBOX_PROBE_TARGETS_ENV = 'ORBIT_SANDBOX_PROBE_TARGETS';
/** The public resolvers the canary must reach (§3). */
export const SANDBOX_RESOLVERS_ENV = 'ORBIT_SANDBOX_RESOLVERS';

/** The run Pod's grace (§4.3): the supervisor's 20 s wait and the volume's sync. */
export const SANDBOX_TERMINATION_GRACE_SECONDS = 30;
/** The canary's fixed amounts, which the operator leaves room for in the namespace's ResourceQuota (Q8). */
export const SANDBOX_CANARY_RESOURCES = Object.freeze({ cpu: '100m', memory: '128Mi', 'ephemeral-storage': '64Mi' });
/** The canary never lingers: it probes and exits, and the kubelet ends it at this deadline. */
export const SANDBOX_CANARY_DEADLINE_SECONDS = 120;
/** The unpack Pod's emptyDir holds one static binary. */
export const SANDBOX_UNPACK_BIN_SIZE_LIMIT = '64Mi';

export function sandboxPvcName(sandboxId: string): string {
  return `sandbox-${sandboxId}`;
}
export function sandboxUnpackPodName(sandboxId: string): string {
  return `sandbox-${sandboxId}-unpack`;
}
export function sandboxRunPodName(sandboxId: string): string {
  return `sandbox-${sandboxId}-run`;
}
export function sandboxCanaryPodName(canaryId: string): string {
  return `sandbox-canary-${canaryId}`;
}

/** Which sandbox Pod a name is, or null for a name no sandbox Pod has. */
export function sandboxPodOfName(name: string | undefined): { kind: SandboxPodKind; id: string } | null {
  const match = /^sandbox-((?:android-|windows-)?canary-)?([0-9a-f-]{36})(-unpack|-run)?$/.exec(name ?? '');
  if (!match || !UUID.test(match[2])) return null;
  if (match[1] && !match[3]) return { kind: 'canary', id: match[2] };
  if (!match[1] && match[3]) return { kind: match[3] === '-run' ? 'run' : 'unpack', id: match[2] };
  return null;
}

/** The deployment id a sandbox row and its objects carry: the profile's environment. */
export function sandboxDeploymentId(profile: Pick<ManagedRunnerProfile, 'environmentId'>): string {
  return profile.environmentId;
}

/** What a sandbox Pod is built from: the row's identity, image and the compute it holds (§5). */
export interface SandboxPodRow {
  id: string;
  deploymentId: string;
  imageRef: string;
  imageDigest: string | null;
  reservedCpu: number;
  reservedMemoryMiB: number;
  reservedEphemeralMiB: number;
}

type Resources = Record<'cpu' | 'memory' | 'ephemeral-storage', string>;
type RequestsAndLimits = { requests: Resources; limits: Resources };

/**
 * Quantities as the API server writes them back (k3s v1.36.5 shows `1000m` as `1` and `4096Mi` as `4Gi` to
 * admission), so the Pod the manager sends is the Pod the webhook sees.
 */
export function canonicalCpu(millis: number): string {
  return millis % 1000 === 0 ? String(millis / 1000) : `${millis}m`;
}
export function canonicalMiB(mib: number): string {
  let value = mib;
  let unit = 0;
  const units = ['Mi', 'Gi', 'Ti', 'Pi'];
  while (value !== 0 && value % 1024 === 0 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value}${units[unit]}`;
}

/**
 * A sandbox Pod's resources, from the reservation its row holds and nothing else: `createSandbox` and `wakeSandbox`
 * (managed-sandbox-capacity.ts) write that reservation from the profile's per-sandbox sizes (sandbox-sizes.ts), so a Pod
 * never requests more than was reserved for it.
 *
 *   requests   CPU is `cpuRequestFactor` × reserved CPU, memory is `memoryRequestFactor` × reserved memory (allowing
 *              CPU and memory overcommitment on the node), and ephemeral storage is the full reservation
 *   memory     request = `memoryRequestFactor` × reserved memory (0.5 by default); limit = reserved memory. At the
 *              limit the cgroup's OOM kill takes gVisor's sentry and the whole sandbox with it (T1b): the manager
 *              records that as OUT_OF_MEMORY (sandbox-lifecycle.ts).
 *   CPU        request = `cpuRequestFactor` × reserved CPU (0.5 by default); limit = `cpuLimitFactor` × reserved CPU
 *              (2 by default), above the request on purpose: it makes the Pod Burstable, never
 *              Guaranteed, so a sandbox never gets Guaranteed's oom_score_adj (-997), and node-pressure eviction never
 *              ranks it beside a Guaranteed runner.
 *   ephemeral  limit = request: the base root's little, and in the unpack Pod what containerd copies of the image's
 *              VOLUME content onto the node's disk (§4.3).
 */
function rowResources(row: SandboxPodRow, sandbox: ManagedRunnerSandboxProfile): RequestsAndLimits {
  const sizes = sandboxSizes(sandbox);
  const memoryRequest = canonicalMiB(scaledMemoryMiB(row.reservedMemoryMiB, sizes.memoryRequestFactor));
  const memoryLimit = canonicalMiB(row.reservedMemoryMiB);
  const ephemeral = canonicalMiB(row.reservedEphemeralMiB);
  return {
    requests: { cpu: canonicalCpu(scaledCpuMillis(row.reservedCpu, sizes.cpuRequestFactor)), memory: memoryRequest, 'ephemeral-storage': ephemeral },
    limits: { cpu: canonicalCpu(scaledCpuMillis(row.reservedCpu, sizes.cpuLimitFactor)), memory: memoryLimit, 'ephemeral-storage': ephemeral },
  };
}

/**
 * The reference the unpack Pod pulls: the row's image by its digest, never by the tag the agent named. A tag or a
 * digest already in the reference is replaced, so `postgres:17` with `sha256:…` is `postgres@sha256:…`.
 */
export function sandboxImagePullRef(imageRef: string, imageDigest: string): string {
  const at = imageRef.indexOf('@');
  let repository = at >= 0 ? imageRef.slice(0, at) : imageRef;
  const colon = repository.lastIndexOf(':');
  if (colon > repository.lastIndexOf('/')) repository = repository.slice(0, colon);
  return `${repository}@${imageDigest}`;
}

function labels(deploymentId: string, kind: SandboxPodKind, sandboxId?: string): Record<string, string> {
  return {
    'app.kubernetes.io/name': SANDBOX_APP_LABEL_VALUE,
    [SANDBOX_DEPLOYMENT_LABEL]: deploymentId,
    ...(sandboxId ? { [SANDBOX_ID_LABEL]: sandboxId } : {}),
    [SANDBOX_POD_LABEL]: kind,
  };
}

/** What every sandbox Pod's spec has (§4.1). */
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

function container(name: string, image: string, command: readonly string[], resources: RequestsAndLimits, extra: Record<string, unknown>) {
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

/** The unpack Pod (§4.3): the requested image by digest, running only the copier, with the PVC at /target. */
export function buildSandboxUnpackPod(row: SandboxPodRow, sandbox: ManagedRunnerSandboxProfile): Pod {
  if (!row.imageDigest) throw new Error(`sandbox ${row.id} has no image digest to unpack`);
  const resources = rowResources(row, sandbox);
  const asRoot = { runAsUser: 0, runAsGroup: 0, privileged: false };
  return pod(sandboxUnpackPodName(row.id), sandbox.context.namespace, labels(row.deploymentId, 'unpack', row.id), {
    ...commonSpec(sandbox),
    initContainers: [container('orbit-init', sandbox.baseImage, SANDBOX_INSTALL_COMMAND, resources, {
      securityContext: { ...asRoot, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true },
      volumeMounts: [{ name: 'orbit-bin', mountPath: SANDBOX_UNPACK_BIN_MOUNT }],
    })],
    containers: [container('unpack', sandboxImagePullRef(row.imageRef, row.imageDigest), SANDBOX_UNPACK_COMMAND, resources, {
      securityContext: { ...asRoot, allowPrivilegeEscalation: false },
      volumeMounts: [
        { name: 'data', mountPath: SANDBOX_UNPACK_VOLUME_MOUNT },
        { name: 'orbit-bin', mountPath: SANDBOX_UNPACK_BIN_MOUNT, readOnly: true },
      ],
    })],
    volumes: [
      { name: 'data', persistentVolumeClaim: { claimName: sandboxPvcName(row.id) } },
      { name: 'orbit-bin', emptyDir: { sizeLimit: SANDBOX_UNPACK_BIN_SIZE_LIMIT } },
    ],
  });
}

/** The run Pod (§4.3): `orbit-sandbox-base`, the PVC whole, a read-only root, CAP_SYS_ADMIN its only added capability. */
export function buildSandboxRunPod(row: SandboxPodRow, sandbox: ManagedRunnerSandboxProfile): Pod {
  return pod(sandboxRunPodName(row.id), sandbox.context.namespace, labels(row.deploymentId, 'run', row.id), {
    ...commonSpec(sandbox),
    terminationGracePeriodSeconds: SANDBOX_TERMINATION_GRACE_SECONDS,
    containers: [container('sandbox', sandbox.baseImage, SANDBOX_SERVE_COMMAND, rowResources(row, sandbox), {
      env: [{ name: SANDBOX_PROBE_TARGETS_ENV, value: sandbox.sandboxProbeTargets.join(',') }],
      securityContext: {
        runAsUser: 0,
        runAsGroup: 0,
        privileged: false,
        // Kubernetes requires it with an added capability; it applies inside gVisor's kernel (§4.3).
        allowPrivilegeEscalation: true,
        readOnlyRootFilesystem: true,
        capabilities: { add: ['SYS_ADMIN'] },
      },
      volumeMounts: [{ name: 'data', mountPath: SANDBOX_RUN_VOLUME_MOUNT }],
    })],
    volumes: [{ name: 'data', persistentVolumeClaim: { claimName: sandboxPvcName(row.id) } }],
  });
}

/**
 * What the canary must be refused at (§3): every probe target of the profile, and the cluster's DNS service, which
 * the canary also sends a DNS query over UDP that must go unanswered (src/sandbox-init/canary.go).
 */
export function sandboxCanaryTargets(sandbox: ManagedRunnerSandboxProfile): string[] {
  const dns = sandbox.clusterDns ?? SANDBOX_CLUSTER_DNS_DEFAULT;
  return sandbox.sandboxProbeTargets.includes(dns) ? [...sandbox.sandboxProbeTargets] : [...sandbox.sandboxProbeTargets, dns];
}

/** The readiness canary (§3): under the same RuntimeClass and NetworkPolicy, no volume, no capability. */
export function buildSandboxCanaryPod(canaryId: string, deploymentId: string, sandbox: ManagedRunnerSandboxProfile): Pod {
  return pod(sandboxCanaryPodName(canaryId), sandbox.context.namespace, labels(deploymentId, 'canary'), {
    ...commonSpec(sandbox),
    activeDeadlineSeconds: SANDBOX_CANARY_DEADLINE_SECONDS,
    containers: [container('canary', sandbox.baseImage, SANDBOX_CANARY_COMMAND, { requests: { ...SANDBOX_CANARY_RESOURCES }, limits: { ...SANDBOX_CANARY_RESOURCES } }, {
      env: [
        { name: SANDBOX_PROBE_TARGETS_ENV, value: sandboxCanaryTargets(sandbox).join(',') },
        { name: SANDBOX_RESOLVERS_ENV, value: sandbox.sandboxResolvers.join(',') },
      ],
      securityContext: {
        runAsUser: 0,
        runAsGroup: 0,
        privileged: false,
        allowPrivilegeEscalation: false,
        readOnlyRootFilesystem: true,
        capabilities: { drop: ['ALL'] },
      },
    })],
  });
}

// ---- comparison ------------------------------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };

/**
 * What the API server writes into a Pod before a validating webhook sees it, when the manager left the field out
 * (Kubernetes' Pod defaults and its default admission plugins, measured on k3s v1.36.5): each field with the one
 * value it may have. A field outside this list, or one of these with another value, is a difference.
 */
const DEFAULTED_SPEC: Readonly<Record<string, Json>> = {
  schedulerName: 'default-scheduler',
  securityContext: {},
  serviceAccountName: 'default',
  serviceAccount: 'default',
  priority: 0,
  preemptionPolicy: 'PreemptLowerPriority',
  terminationGracePeriodSeconds: 30,
  // DefaultTolerationSeconds.
  tolerations: [
    { key: 'node.kubernetes.io/not-ready', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
    { key: 'node.kubernetes.io/unreachable', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
  ],
};
const DEFAULTED_CONTAINER: Readonly<Record<string, Json>> = {
  terminationMessagePath: '/dev/termination-log',
  terminationMessagePolicy: 'File',
};

function plain(value: unknown): Json {
  return JSON.parse(JSON.stringify(value ?? null)) as Json;
}

/** The expected spec with every default the API server adds where the manager wrote nothing. */
function defaulted(spec: Record<string, unknown>): Record<string, Json> {
  const out = plain(spec) as Record<string, Json>;
  for (const [key, value] of Object.entries(DEFAULTED_SPEC)) if (!(key in out)) out[key] = value;
  for (const list of ['initContainers', 'containers'] as const) {
    const containers = out[list];
    if (!Array.isArray(containers)) continue;
    for (const c of containers as Array<Record<string, Json>>) {
      for (const [key, value] of Object.entries(DEFAULTED_CONTAINER)) if (!(key in c)) c[key] = value;
    }
  }
  return out;
}

/** The first path where `actual` differs from `expected`, or null when they are the same JSON. */
function firstDifference(actual: Json, expected: Json, at: string): string | null {
  if (Array.isArray(expected) || Array.isArray(actual)) {
    if (!Array.isArray(expected) || !Array.isArray(actual)) return at;
    if (actual.length !== expected.length) return `${at} (${actual.length} entries, not ${expected.length})`;
    for (let i = 0; i < expected.length; i += 1) {
      const found = firstDifference(actual[i], expected[i], `${at}[${i}]`);
      if (found) return found;
    }
    return null;
  }
  if (expected && typeof expected === 'object' && actual && typeof actual === 'object') {
    for (const key of new Set([...Object.keys(expected), ...Object.keys(actual)].sort())) {
      if (!(key in expected)) return `${at}.${key} (not in the shape)`;
      if (!(key in actual)) return `${at}.${key} (missing)`;
      const found = firstDifference(actual[key], expected[key], `${at}.${key}`);
      if (found) return found;
    }
    return null;
  }
  return actual === expected ? null : at;
}

function sameJson(a: unknown, b: unknown): boolean {
  return firstDifference(plain(a), plain(b), '') === null;
}

/**
 * The annotations the API server may write before admission: for a container with a Localhost `appArmorProfile`
 * (only the Windows Pods have one), its deprecated per-container AppArmor annotation, which the Pod strategy syncs
 * from the field for kubelets that read only the annotation (KEP-24's version skew). Nothing else.
 */
function apiServerAnnotations(expected: Pod): Record<string, string> {
  const out: Record<string, string> = {};
  for (const c of (expected.spec.containers as Array<{ name: string; securityContext?: { appArmorProfile?: { type?: string; localhostProfile?: string } } }> | undefined) ?? []) {
    const profile = c.securityContext?.appArmorProfile;
    if (profile?.type === 'Localhost' && profile.localhostProfile) out[`container.apparmor.security.beta.kubernetes.io/${c.name}`] = `localhost/${profile.localhostProfile}`;
  }
  return out;
}

/** Why `actual` (as the API server shows it to admission) is not the Pod `expected`, or null when it is. */
export function sandboxPodDifference(actual: Pod, expected: Pod): string | null {
  const meta = actual.metadata ?? {};
  if (meta.name !== expected.metadata.name) return `its name is not ${expected.metadata.name}`;
  const annotations = meta.annotations ?? {};
  if (Object.keys(annotations).length > 0 && !sameJson(annotations, apiServerAnnotations(expected))) return 'it has annotations';
  if ((meta.ownerReferences ?? []).length > 0) return 'it has an owner';
  if ((meta.finalizers ?? []).length > 0) return 'it has finalizers';
  const labelsDiffer = firstDifference(plain(meta.labels ?? {}), plain(expected.metadata.labels), 'metadata.labels');
  if (labelsDiffer) return `${labelsDiffer} differs`;
  const specDiffers = firstDifference(plain(actual.spec), defaulted(expected.spec), 'spec');
  return specDiffers ? `${specDiffers} differs` : null;
}

function androidPod(id: string, deployment: string, sandbox: ManagedRunnerSandboxProfile,
  config: AndroidConfig, name: AndroidProfileName, run: boolean): Pod {
  const profile = config.profiles[name];
  const resources = { memory: canonicalMiB(profile.memoryMiB), 'ephemeral-storage': canonicalMiB(profile.ephemeralMiB), [config.kvmResourceName]: '1' };
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name: run ? sandboxRunPodName(id) : 'sandbox-android-canary-' + id, namespace: sandbox.context.namespace, labels: {
      'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': deployment,
      'orbit.dev/sandbox-kind': 'android', 'orbit.dev/android-profile': name, 'orbit.dev/sandbox-pod': run ? 'run' : 'canary', ...(run ? { [SANDBOX_ID_LABEL]: id } : {}),
    } },
    spec: {
      nodeSelector: config.nodeSelector, restartPolicy: 'Never', terminationGracePeriodSeconds: 30,
      ...(run ? {} : { activeDeadlineSeconds: config.canary.deadlineSeconds }), automountServiceAccountToken: false, enableServiceLinks: false,
      dnsPolicy: 'None', dnsConfig: { nameservers: sandbox.sandboxResolvers },
      securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001,
        supplementalGroups: [config.kvmGid], seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{
        name: 'emulator', image: profile.image, imagePullPolicy: 'IfNotPresent', command: ['/.orbit/orbit-emu-init', run ? 'serve' : 'canary'],
        env: [
          { name: 'ORBIT_SANDBOX_PROBE_TARGETS', value: sandbox.sandboxProbeTargets.join(',') },
          { name: 'ORBIT_SANDBOX_CLUSTER_DNS', value: sandbox.clusterDns ?? SANDBOX_CLUSTER_DNS_DEFAULT },
          { name: 'ORBIT_SANDBOX_RESOLVERS', value: sandbox.sandboxResolvers.join(',') },
          { name: 'ORBIT_ANDROID_BOOT_TIMEOUT_SECONDS', value: String(config.canary.bootTimeoutSeconds) },
        ],
        resources: { requests: { cpu: String(profile.cpuMillis / 1000), ...resources }, limits: { cpu: String(profile.cpuLimitMillis / 1000), ...resources } },
        securityContext: { privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
        volumeMounts: [{ name: 'scratch', mountPath: '/scratch' }, { name: 'adb-key', mountPath: '/run/orbit/adb-key', readOnly: true }],
      }],
      volumes: [{ name: 'scratch', emptyDir: { sizeLimit: '1792Mi' } }, { name: 'adb-key', secret: {
        secretName: profile.adbKeySecret, optional: false, defaultMode: 0o440, items: [{ key: 'adbkey', path: 'adbkey' }],
      } }],
    },
  };
}

export function buildAndroidCanaryPod(id: string, deployment: string, sandbox: ManagedRunnerSandboxProfile,
  config: AndroidConfig, name: AndroidProfileName): Pod {
  return androidPod(id, deployment, sandbox, config, name, false);
}

export function buildAndroidSandboxRunPod(row: SandboxPodRow & { androidProfile?: string | null }, sandbox: ManagedRunnerSandboxProfile): Pod {
  const config = sandbox.android;
  const name = row.androidProfile;
  if (!config?.enabled || (name !== 'api36-phone' && name !== 'api36-tablet')) throw new Error('Android profile is unavailable.');
  const profile = config.profiles[name];
  if (profile.image !== row.imageRef || row.imageDigest !== profile.image.split('@')[1]
      || row.reservedCpu !== profile.cpuMillis || row.reservedMemoryMiB !== profile.memoryMiB
      || row.reservedEphemeralMiB !== profile.ephemeralMiB) throw new Error('Android reservation or frozen image differs from the profile.');
  return androidPod(row.id, row.deploymentId, sandbox, config, name, true);
}

/** PID 1 of the Windows run and canary Pods (docs/windows-sandbox-design.md §6), and the only program the manager execs. */
export const WINDOWS_INIT = '/.orbit/orbit-win-init';
/** The Windows Pods' one container. */
export const WINDOWS_CONTAINER = 'vm';
/** The two node-installed Localhost profiles passt needs (§4): the only ones admission allows, and only on Windows. */
export const WINDOWS_SECCOMP_PROFILE = 'profiles/orbit-win-passt.json';
export const WINDOWS_APPARMOR_PROFILE = 'orbit-win-passt';
/** The disk-backed scratch emptyDir: 1 GiB of the 16 GiB ephemeral limit is left for logs and other Pod-local charges. */
export const WINDOWS_SCRATCH_SIZE_LIMIT = '15Gi';

export function windowsCanaryPodName(canaryId: string): string {
  return `sandbox-windows-canary-${canaryId}`;
}

/**
 * The Windows run and canary Pods (§4): the W1b "P1" Pod, Android's shape with container `vm`, no Secret and the
 * two Localhost security profiles. Everything comes from the trusted profile; the row adds only its id, deployment and
 * size. A size other than the image's base is named to PID 1, which restores that size's checkpoint.
 */
function windowsPod(id: string, deployment: string, sandbox: ManagedRunnerSandboxProfile,
  config: WindowsConfig, name: WindowsProfileName, run: boolean, cores: WindowsCores): Pod {
  const profile = config.profiles[name];
  const size = windowsSizes[cores];
  const fixed = { memory: canonicalMiB(size.memoryMiB), 'ephemeral-storage': canonicalMiB(size.ephemeralMiB), [config.kvmResourceName]: '1' };
  return {
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name: run ? sandboxRunPodName(id) : windowsCanaryPodName(id), namespace: sandbox.context.namespace, labels: {
      'app.kubernetes.io/name': SANDBOX_APP_LABEL_VALUE, [SANDBOX_DEPLOYMENT_LABEL]: deployment,
      ...(run ? { [SANDBOX_ID_LABEL]: id } : {}), [SANDBOX_POD_LABEL]: run ? 'run' : 'canary',
      'orbit.dev/sandbox-kind': 'windows', 'orbit.dev/windows-profile': name,
    } },
    spec: {
      nodeSelector: { ...config.nodeSelector }, restartPolicy: 'Never', terminationGracePeriodSeconds: SANDBOX_TERMINATION_GRACE_SECONDS,
      ...(run ? {} : { activeDeadlineSeconds: config.canary.deadlineSeconds }), automountServiceAccountToken: false, enableServiceLinks: false,
      dnsPolicy: 'None', dnsConfig: { nameservers: [...sandbox.sandboxResolvers] },
      securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001,
        supplementalGroups: [config.kvmGid], seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{
        name: WINDOWS_CONTAINER, image: profile.image, imagePullPolicy: 'IfNotPresent', command: [WINDOWS_INIT, run ? 'serve' : 'canary'],
        env: [
          { name: SANDBOX_PROBE_TARGETS_ENV, value: sandbox.sandboxProbeTargets.join(',') },
          { name: 'ORBIT_SANDBOX_CLUSTER_DNS', value: sandbox.clusterDns ?? SANDBOX_CLUSTER_DNS_DEFAULT },
          { name: SANDBOX_RESOLVERS_ENV, value: sandbox.sandboxResolvers.join(',') },
          { name: 'ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS', value: String(config.canary.bootTimeoutSeconds) },
          ...(cores === WINDOWS_BASE_CORES ? [] : [{ name: 'ORBIT_WINDOWS_CORES', value: String(cores) }]),
        ],
        resources: {
          requests: { cpu: canonicalCpu(size.cpuMillis), ...fixed },
          limits: { cpu: canonicalCpu(size.cpuLimitMillis), ...fixed },
        },
        securityContext: {
          privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] },
          seccompProfile: { type: 'Localhost', localhostProfile: WINDOWS_SECCOMP_PROFILE },
          appArmorProfile: { type: 'Localhost', localhostProfile: WINDOWS_APPARMOR_PROFILE },
        },
        volumeMounts: [{ name: 'scratch', mountPath: '/scratch' }],
      }],
      volumes: [{ name: 'scratch', emptyDir: { sizeLimit: WINDOWS_SCRATCH_SIZE_LIMIT } }],
    },
  };
}

/** One Windows profile's readiness canary (§4): the default size's run Pod, `canary`, a deadline. */
export function buildWindowsCanaryPod(id: string, deployment: string, sandbox: ManagedRunnerSandboxProfile,
  config: WindowsConfig, name: WindowsProfileName): Pod {
  return windowsPod(id, deployment, sandbox, config, name, false, windowsDefaultCores(config.profiles[name]));
}

/**
 * A Windows row's run Pod. Refused unless Windows is on, the row's profile is one of D2's, and the row froze exactly
 * that profile's image and digest and the reservation of a size its image has: a row can never ask for another.
 */
export function buildWindowsSandboxRunPod(row: SandboxPodRow & { windowsProfile?: string | null }, sandbox: ManagedRunnerSandboxProfile): Pod {
  const config = sandbox.windows;
  const name = windowsProfiles.find(known => known === row.windowsProfile);
  if (!config?.enabled || !name) throw new Error('Windows profile is unavailable.');
  const profile = config.profiles[name];
  const cores = windowsCoresOf(row.reservedCpu);
  if (profile.image !== row.imageRef || row.imageDigest !== profile.image.split('@')[1]
      || !cores || !profile.cores.includes(cores) || row.reservedMemoryMiB !== windowsSizes[cores].memoryMiB
      || row.reservedEphemeralMiB !== windowsSizes[cores].ephemeralMiB) throw new Error('Windows reservation or frozen image differs from the profile.');
  return windowsPod(row.id, row.deploymentId, sandbox, config, name, true, cores);
}
