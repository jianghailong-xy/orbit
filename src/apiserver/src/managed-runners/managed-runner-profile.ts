import { parseAndroidSection, type AndroidSection } from './android-sandbox-profile';
import { parseMacosSection, type MacosSection } from './macos-sandbox-profile';
import { parseWindowsSection, type WindowsSection } from './windows-sandbox-profile';
import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { isAbsolute } from 'node:path';

import { MANAGED_RUNNER_BACKENDS } from './managed-runner-backend';
import { capacityBudget, computeShare, quantityUnits, storageShare } from './managed-runner-capacity';
import { parseSandboxDeadlines, type SandboxDeadlineProfile } from './sandbox-deadlines';
import { parseSandboxSizes, type SandboxSizeProfile } from './sandbox-sizes';
import { parseSandboxDefaultImage, type SandboxDefaultImage } from './sandbox-registry';

/**
 * The environment a managed runner manager may act in: one authorized test environment, named in a
 * JSON file whose path is ORBIT_MANAGED_RUNNERS_PROFILE (docs/managed-runner-design.md, "Optional
 * test deployment boundary"; example in deploy/managed-runner/manager-profile.example.json).
 *
 * Read only when ORBIT_MANAGED_RUNNERS_ENABLED=true, and only from that explicit path. It names the
 * exact kubeconfig file, context, API server and namespace — the manager never falls back to a
 * current context, a default namespace, KUBECONFIG, ~/.kube or in-cluster credentials — and states
 * every lifecycle budget, because none of them is a fact this repository can supply. A profile
 * that is missing anything leaves the feature unavailable; ordinary login is unaffected.
 *
 * `backend` chooses the run backend (managed-runner-backend.ts). Absent, it is `kubernetes`, which
 * every profile written before the field existed means; ManagedRunnerProfile is that backend's shape.
 * `docker` is DockerRunnerProfile: one host's Docker, reached only through the restricted Docker
 * channel (deploy/managed-runner/docker-channel), with the same lifecycle budgets and a capacity
 * budget derived from the host unless the profile states it.
 */
export const MANAGED_RUNNERS_PROFILE_ENV = 'ORBIT_MANAGED_RUNNERS_PROFILE';

export interface ManagedRunnerResourceAmounts {
  requests: { cpu: string; memory: string };
  limits: { cpu: string; memory: string };
}

export interface ManagedRunnerVmConfig {
  enabled: true;
  image: string;
  nodeSelector: Record<string, string>;
  tolerations: Array<{ key: string; operator: 'Equal'; value: string; effect: 'NoSchedule' }>;
  kvmResourceName: string;
  kvmGid: number;
  guestMemoryExtra: string;
  podMemoryExtra: string;
}

export interface ManagedRunnerProfile {
  schemaVersion: 1;
  valueKind: 'actual';
  /** The run backend. Absent: `kubernetes`; a profile states it only when its file does. */
  backend?: 'kubernetes';
  /** The authorized environment's name: the Pod's `orbit-test-environment` label. */
  environmentId: string;
  /** Recorded on every mapping as its cluster; with namespace and PVC name, the location key. */
  clusterKey: string;
  /** Recorded on every mapping as `resourceProfileId`. */
  resourceProfileId: string;
  kubernetes: {
    /** Absolute path of a JSON kubeconfig. Only the context named below is read from it. */
    kubeconfig: string;
    context: string;
    /** The API server the context must point at, compared before the first request. */
    apiServer: string;
    namespace: string;
  };
  /**
   * A runner's data volume (its claim's class and size). Its size follows its CPU: `diskGiBPerCore` GiB for each core
   * of the size it is built at (its own, or the profile's default; managed-runner-size.ts `runnerVolumeBytes`), rounded
   * up to a whole GiB, and never less than `capacity`. A resize to more cores grows the volume; a volume never shrinks.
   *
   * `previousClassNames` lists earlier storage classes existing runners may still live on while new runners, the volume
   * pool, and volume-switch migrations use `className`. Absent: only `className` is accepted.
   */
  storage: { className: string; previousClassNames?: string[]; capacity: string; diskGiBPerCore: number };
  /**
   * The Drive (docs/drive-technical-design.md §6.1). Absent, runner Pods get no drive: the
   * `drive.orbit.dev` CSI plugin (deploy/managed-runner/drive-csi) is not installed in this environment. Present, every
   * runner Pod receives the drive at /run/orbit-drive, and the manager writes each generation's mount credential into
   * Secret `mrf-<runner uuid>` of `namespace`, where only the plugin reads it.
   */
  files?: { namespace: string };
  /**
   * Pre-warmed blank data volumes (Tier 5A, docs/managed-runner-volume-pool.md). Absent, or `size` 0: every new
   * runner's volume is provisioned on demand, as before. `size` N (at most MANAGED_VOLUME_POOL_MAX): the manager keeps
   * N formatted, initialized volumes of `storage` ready, and a new runner's fixed-name claim binds to one of them
   * instead of waiting for a volume to be provisioned and formatted; when none is ready it is provisioned on demand.
   * Needs the pool's RBAC and admission rules (deploy/managed-runner/admission/volume-pool-admission-webhook.template.json).
   * Size 0 with the section kept finishes the fills already under way and claims nothing.
   */
  volumePool?: { size: number };
  /**
   * Orbit Cloud sandboxes (docs/sandbox-design.md §3-§5). Absent, this environment has none. Present, it is the second
   * context the sandbox manager acts in, and every fact the sandbox tasks read from the profile. The switch
   * (managed-runner-sandbox-gate.ts) is separate: a profile carrying this does nothing while it is off.
   */
  sandbox?: ManagedRunnerSandboxProfile;
  /**
   * Orbit Cloud persistent hosted services (docs/cloud-services-design.md §1, §3.3, §3.4; milestone S1).
   * Absent, this environment runs no hosted services. Present, it names the dedicated `orbit-cloud-services`
   * Kubernetes context and manager identity (separate from both runners and sandboxes).
   */
  services?: ManagedRunnerServicesProfile;
  runner: {
    vm?: ManagedRunnerVmConfig | { enabled: false };
    /** Pinned by digest: `<repository>@sha256:<64 hex>`. */
    image: string;
    /** The image `image` replaced, pinned the same way: the admission guard also admits a Pod wholly on it, so an
     *  apiserver that still pins it can create Pods during a deploy. Nothing makes a Pod from it by this profile. */
    previousImage?: string;
    /** That image's `org.opencontainers.image.revision` label, the source commit it was built from: what the status
     *  names as the current build when a runner runs an older one. Optional: without it the status cannot tell. */
    imageRevision?: string;
    /** That image's `org.opencontainers.image.version` label, the release it was published for, which its runner
     *  reports as its version: what the status compares a runner's reported version with. Optional: without it the
     *  status compares by revision. */
    imageVersion?: string;
    /** The image of the newest stable release (a `vX.Y.Z` tag) at or behind the deployed commit, pinned the same way:
     *  an account without Beta updates has its Pods made from it and is rolled onto it, and the admission guard also
     *  admits a Pod wholly on it (docs/runner-beta-updates-design.md §3). Absent until a stable release exists. */
    stableImage?: string;
    /** `stableImage`'s source commit, as `imageRevision` is `image`'s: what lets such an account be offered Update Now
     *  onto it. Only beside `stableImage`. */
    stableImageRevision?: string;
    /** The stable release `stableImage` was published for, `X.Y.Z`, as `imageVersion` is `image`'s. Only beside
     *  `stableImage`: without it no runner on a beta is moved onto `stableImage` while it runs (decision B1). With
     *  `stableImagePinned`, a prerelease (`0.2.2-beta.17`) is accepted too. */
    stableImageVersion?: string;
    /** `true`: the operator pinned `stableImage` (with its revision and version) by hand, and the two-stage deploy keeps
     *  it rather than write the newest `vX.Y.Z` tag's image (deploy/managed-runner/README.md, "Pinning the stable
     *  image"). Only beside `stableImage`. */
    stableImagePinned?: boolean;
    /** The Orbit server the runner reports to: HTTPS, or HTTP to a loopback address. */
    serverUrl: string;
    /** Host names every runner Pod resolves to a private address of this deployment instead of asking DNS: the
     *  Kubernetes `hostAliases` shape, written into the Pod's /etc/hosts. One of them is `serverUrl`'s host, which
     *  stays https, so the public certificate proves the private address is this deployment. Absent, Pods get none. */
    hostAliases?: ManagedRunnerHostAlias[];
    maxConcurrent: number;
    tmpSizeLimit: string;
    resources: { runner: ManagedRunnerResourceAmounts; init: ManagedRunnerResourceAmounts };
  };
  /**
   * The single-Pod admission guard (managed-runner-admission.ts). The manager creates nothing until a
   * dry run shows the guard refusing a Pod it must refuse.
   */
  admission: {
    /** The username the API server gives the manager's credential (request.userInfo.username):
     *  the only identity allowed to create a Pod that uses a managed runner volume. */
    managerUsername: string;
    /** SHA-256 (hex) of the bearer token the API server presents to the webhook. Never the token. */
    webhookTokenSha256: string;
  };
  /**
   * The fixed budget of this environment (managed-runner-capacity.ts): what every managed runner
   * holding compute may reserve together, and, where it has one, the storage pool every data volume is reserved from.
   * Supplied by the test owner; never derived from what the cluster reports or from session limits.
   */
  capacity: {
    /** Absent: no runner waits for compute in Orbit; the Kubernetes scheduler alone decides what fits on a node. */
    compute?: {
      /** CPU requests, summed over every runner Pod admitted at once. */
      cpu: string;
      /** Memory requests, likewise. */
      memory: string;
      /**
       * Ephemeral storage: each Pod reserves `runner.tmpSizeLimit` of it. Its /tmp is no longer ephemeral storage but a
       * directory of its data volume (managed-runner-resources.ts TMP_SUBPATH), so this is a reservation, not a bound.
       */
      ephemeralStorage: string;
      /** Runner Pods admitted at once. */
      pods: number;
      /** Data volumes attached at once: one per admitted Pod. */
      attachments: number;
      kvmSlots?: number;
    };
    /** Absent: no runner waits for storage, and whoever runs the storage watches how full it is. */
    storage?: {
      /** The pool's safe usable capacity: after replication and near-full thresholds, not raw disk. */
      usable: string;
      /** Kept free of data volumes: snapshots, backups and recovery. */
      headroom: string;
    };
    /** Managed users whose runner holds compute at once. Absent: any number. */
    maxActiveUsers?: number;
  };
  lifecycle: {
    /** Attempts in a row — failed tries on the way up, and restarts after an instance stopped — before the mapping is FAILED. */
    maxAttempts: number;
    backoffBaseSeconds: number;
    backoffMaxSeconds: number;
    /** From the first provisioning step to a fresh heartbeat. */
    startupDeadlineSeconds: number;
    requestTimeoutSeconds: number;
    leaseSeconds: number;
    pollIntervalSeconds: number;
    /** A heartbeat older than this does not make or keep a runner usable. */
    heartbeatFreshSeconds: number;
    /** How long a READY runner with no work and no demand stays up before it drains to sleep. */
    idleSeconds: number;
    /** How often an intent waiting for capacity tries again when no release told it to. */
    capacityRetrySeconds: number;
    /** How long a runner asked to stop for sleep may take before the delay is reported. It is
     *  never forced: only its own exit, as the kubelet reports it, ends the instance. */
    drainSeconds: number;
  };
}

/** The namespace sandboxes run in (docs/sandbox-design.md §4.1), kept apart from the runners'. */
export const SANDBOX_NAMESPACE = 'orbit-cloud-sandboxes';
/** The namespace persistent hosted services run in (docs/cloud-services-design.md §1, §4.3). */
export const SERVICE_NAMESPACE = 'orbit-cloud-services';

/** What the hosted services manager acts on (docs/cloud-services-design.md §3.3, §3.4; milestone S1). */
export interface ManagedRunnerServicesProfile {
  context: {
    kubeconfig: string;
    context: string;
    apiServer: string;
    /** Always `orbit-cloud-services`, and never the runners' or sandboxes' namespace. */
    namespace: string;
    /** The username the API server gives the service manager's credential; never the runner or sandbox manager's. */
    username: string;
  };
}
/** k3s's cluster DNS service (its `--cluster-dns` default), for a profile that names none (`sandbox.clusterDns`). */
export const SANDBOX_CLUSTER_DNS_DEFAULT = '10.43.0.10:53';
/** The StorageClass of a sandbox's volume (§4.2). */
export const SANDBOX_STORAGE_CLASS = 'sandbox-data-xfs';

/** What serves a sandbox preview route (docs/cloud-services-design.md §2–§3): the dedicated registrable
 * domain, the namespace of `orbit-preview-edge`, the HMAC key signing `X-Orbit-Preview-Target`, and the edge
 * proxy's Ed25519 public key the supervisor's `:7421` forwarder pins. Absent, this environment serves no
 * previews even with ORBIT_MANAGED_RUNNER_PREVIEW_ENABLED=true. */
export interface ManagedRunnerSandboxPreviewProfile {
  /** Dedicated registrable domain of `*.PREVIEW_DOMAIN` (e.g. `orbitd.app`): never `orbitd.io`. */
  domain: string;
  /** Namespace of `orbit-preview-edge` (the P3 kit's `orbit-cloud-ingress`). */
  edgeNamespace: string;
  /** 256-bit HMAC key, 64 lowercase hex digits. Stored as a Kubernetes Secret by the P3 kit, never on argv. */
  hmacKey: string;
  /** The edge proxy's Ed25519 public key, 64 lowercase hex digits (32 bytes), pinned by `:7421`. */
  edgePublicKey: string;
}

/** What the sandbox manager acts on (docs/sandbox-design.md §4.1, §4.4, §5). */
export interface ManagedRunnerSandboxProfile {
  android?: AndroidSection;
  windows?: WindowsSection;
  macos?: MacosSection;
  /** The second context: the cluster's kubeconfig and context, API server, namespace and the identity of its manager. */
  context: {
    kubeconfig: string;
    context: string;
    apiServer: string;
    /** Always `orbit-cloud-sandboxes`, and never the runners' namespace. */
    namespace: string;
    /** The username the API server gives the sandbox manager's credential; never the runner manager's. */
    username: string;
  };
  /** The gVisor RuntimeClass every sandbox Pod runs under. */
  runtimeClass: string;
  /**
   * `orbit-sandbox-base` pinned by digest (`<repository>@sha256:<64 hex>`): `scratch` plus `orbit-sandbox-init` at
   * `/.orbit/init`, shipped with each release (§4.3). The run Pod, the unpack Pod's init container and the canary run it.
   */
  baseImage: string;
  /**
   * `orbit-sandbox`, the image of a sandbox_create that names none (§4.5): pinned by digest in the deployment's own
   * registry, with its Env, WorkingDir and compressed size, so it is never resolved from a registry (sandbox-registry.ts).
   */
  defaultImage: SandboxDefaultImage;
  /** Always `sandbox-data-xfs`. */
  storageClass: string;
  /** IPv4 CIDRs the NetworkPolicy refuses besides the private ranges: the node's public addresses, the cluster's and Ceph's hosts (§4.4). */
  sandboxBlockedCidrs: string[];
  /** `host:port` pairs inside the refused ranges that are known to listen, which the canary must be refused at (§3, §4.4). */
  sandboxProbeTargets: string[];
  /** The public DNS resolvers a sandbox Pod gets in place of the cluster's (`dnsPolicy: None`; at most three). */
  sandboxResolvers: string[];
  /**
   * The cluster's DNS service, `ip:port`, which the canary must be refused at (§3): absent, k3s's default,
   * SANDBOX_CLUSTER_DNS_DEFAULT.
   */
  clusterDns?: string;
  /**
   * How long each lifecycle state may last (sandbox-deadlines.ts, §6), as the operator wrote it: absent, or any of its
   * fields; §6's default applies to the rest.
   */
  deadlines?: SandboxDeadlineProfile;
  /**
   * The per-sandbox default CPU, the memory and the disk each core carries, the ephemeral storage and the CPU limit
   * factor (sandbox-sizes.ts, §4.3, §5), as the operator wrote them: absent, or any of its fields, today's value
   * applies. It holds no CPU, memory or disk ceiling: the largest sandbox is set in Admin.
   */
  sizes?: SandboxSizeProfile;
  /**
   * A Cloud runner's worktree mount goes straight to the sandbox's run Pod, the relay its fallback
   * (docs/sandbox-worktree-mount-plan.md §6.13). Absent or false, every mount stays on the relay. The operator turns it
   * on once runner Pods and sandbox Pods share one pod network and the direct path's kit is applied
   * (deploy/managed-runner/mount-direct/README.md).
   */
  mountDirect?: boolean;
  /**
   * Sandbox previews (docs/cloud-services-design.md §2–§3, milestone P1). Absent, this environment serves no
   * previews even with the preview switch on. Present, it names the preview domain, the edge namespace, and the
   * HMAC and Ed25519 keys below.
   */
  preview?: ManagedRunnerSandboxPreviewProfile;
}

/**
 * The Docker backend's environment (docker-backend.ts): one host's Docker, reached only through the
 * restricted Docker channel, never its socket. Every amount a runner reserves is stated here; the
 * pool's budget is derived from the host the channel reports (CPU, memory, the disk Docker's
 * volumes live on) less a reserve, unless `capacity` states a dimension outright.
 */
export interface DockerRunnerProfile {
  schemaVersion: 1;
  valueKind: 'actual';
  backend: 'docker';
  environmentId: string;
  /** Recorded on every mapping as its cluster; with the instance (the mapping's namespace), the pool's key. */
  clusterKey: string;
  resourceProfileId: string;
  /**
   * The channel host. A profile that names several (`docker.hosts`) has the first one's fields here and
   * every host, the first included, in `hosts`; one that names a single channel has no `hosts`.
   */
  docker: DockerChannelHost & { hosts?: DockerRunnerHost[] };
  /** One data volume's disk limit, and its storage share of the pool. */
  storage: { capacity: string };
  runner: {
    /**
     * The managed runner image, by its image ID: `sha256:<64 hex>`. On a profile with a remote host it
     * may be `"channel"` (DOCKER_IMAGE_FROM_CHANNEL): each host's channel says which image it runs.
     */
    image: string;
    /** The Orbit server the runner reports to: HTTPS, or HTTP to a loopback or private address of the host's container network. */
    serverUrl: string;
    maxConcurrent: number;
    /**
     * Each runner's share of the pool's ephemeral-storage budget. It bounds nothing in the container: /tmp is a
     * directory of the runner's data volume (channel.py TMP_SUBPATH), within that volume's disk limit.
     */
    tmpSizeLimit: string;
    /** The container's limits, which are also its compute share: Docker reserves nothing below them. */
    resources: { cpu: string; memory: string; pids: number };
  };
  /** The pool's budget, dimension by dimension; anything not stated is derived from the host. */
  capacity?: {
    compute?: { cpu?: string; memory?: string; ephemeralStorage?: string; pods?: number; attachments?: number };
    storage?: { usable?: string; headroom?: string };
    maxActiveUsers?: number;
    /** What a derived budget leaves to everything else on the host, as fractions: CPU, memory, and disk kept free. */
    reserve?: { cpu?: number; memory?: number; disk?: number };
  };
  lifecycle: ManagedRunnerProfile['lifecycle'];
}

/** One channel host: what its manager and backend are built on. */
export interface DockerChannelHost {
  /** The label value every managed resource carries (`orbit.managed-runner.instance`); the channel's own, and the location's namespace. */
  instanceId: string;
  /** Where the channel listens: a unix socket, a loopback HTTP address, or (remote) HTTP on a private IPv4 address of another host. */
  channel: { socketPath: string } | { url: string };
  /** Absolute path of the file holding the channel's bearer token. */
  tokenFile: string;
}

/** An entry of `docker.hosts`. */
export interface DockerRunnerHost extends DockerChannelHost {
  /** The channel is on another machine: its URL is a private, non-loopback address. */
  remote: boolean;
  /** No new runner is placed here; the ones already here keep running. */
  draining: boolean;
  /** This host's pool budget; absent, the profile's `capacity` (if any), the rest derived from the host. */
  capacity?: DockerRunnerProfile['capacity'];
}

/** A source commit, as the image's revision label carries it. */
const SOURCE_REVISION = /^[0-9a-f]{7,40}$/;
/** A release version, as the image's version label carries it: the release tag without its "v". */
const RELEASE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/;
/** A stable release version: one with no prerelease part. */
const STABLE_RELEASE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+$/;

/** `runner.image` on a remote profile: adopt the image each channel reports in /v1/info. */
export const DOCKER_IMAGE_FROM_CHANNEL = 'channel';

/**
 * The profile's hosts, in its order: the `docker.hosts` list, or the single channel as a one-host list
 * (never draining, remote when its URL is).
 */
export function dockerRunnerHosts(profile: DockerRunnerProfile): DockerRunnerHost[] {
  if (profile.docker.hosts?.length) return profile.docker.hosts;
  const { instanceId, channel, tokenFile } = profile.docker;
  return [{ instanceId, channel, tokenFile, remote: remoteChannel(channel), draining: false }];
}

/** The profile one host's backend acts on: that host's channel and capacity, everything else shared. */
export function dockerHostProfile(profile: DockerRunnerProfile, host: DockerRunnerHost): DockerRunnerProfile {
  if (!profile.docker.hosts) return profile;
  const { capacity, ...rest } = profile;
  const hostCapacity = host.capacity ?? capacity;
  return {
    ...rest,
    docker: { instanceId: host.instanceId, channel: host.channel, tokenFile: host.tokenFile },
    ...(hostCapacity ? { capacity: hostCapacity } : {}),
  };
}

/** A channel URL on another machine: anything but a socket or loopback. */
function remoteChannel(channel: DockerChannelHost['channel']): boolean {
  if (!('url' in channel)) return false;
  try {
    return !['127.0.0.1', '[::1]'].includes(new URL(channel.url).hostname);
  } catch {
    return false;
  }
}

/** A private IPv4 address of another machine: 10/8, 172.16/12, 192.168/16, or the shared 100.64/10 (WireGuard, CGNAT). */
function privateIpv4(hostname: string): boolean {
  if (isIP(hostname) !== 4) return false;
  const [a, b] = hostname.split('.').map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

/** One entry of `runner.hostAliases`: a private address and the names that resolve to it. */
export interface ManagedRunnerHostAlias {
  ip: string;
  hostnames: string[];
}

/** Either backend's profile: the runtime holds whichever its file names. */
export type AnyManagedRunnerProfile = ManagedRunnerProfile | DockerRunnerProfile;

export type ManagedRunnerProfileResult =
  | { ok: true; profile: AnyManagedRunnerProfile }
  | { ok: false; problems: string[] };

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?$/;
const DNS_SUBDOMAIN = /^[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/;
const QUANTITY = /^[0-9]+(\.[0-9]+)?(m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/;
const PINNED_IMAGE = /^[^\s@]+@sha256:[0-9a-f]{64}$/;
const LOCAL_IMAGE_ID = /^sha256:[0-9a-f]{64}$/;
const SHA256_HEX = /^[0-9a-f]{64}$/;
/** What the example files and templates use for a value nobody has supplied yet. */
const PLACEHOLDER = /REPLACE_ME|__[A-Z0-9_]+__|\$\{/;

/** Validate a parsed profile. Every problem is reported, not just the first. */
/** The most pre-warmed volumes a profile may keep (`volumePool.size`): a handful covers the signups of an hour. */
export const MANAGED_VOLUME_POOL_MAX = 10;
/** The owner's ratio (2026-12-18): a Cloud Runner's data volume has 128 GiB for each core, unless the profile says otherwise. */
export const MANAGED_RUNNER_DISK_GIB_PER_CORE = 128;
/** The most `storage.diskGiBPerCore` may say: 1 TiB per core, so 8 cores (the largest size) is 8 TiB. */
const MANAGED_RUNNER_DISK_GIB_PER_CORE_MAX = 1024;

export function parseManagedRunnerProfile(value: unknown): ManagedRunnerProfileResult {
  const problems: string[] = [];
  const at = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
  const text = (path: string, shape?: RegExp, why?: string): string => {
    const v = at(path);
    if (typeof v !== 'string' || v.trim() === '' || v !== v.trim()) {
      problems.push(`${path} must be a non-empty string without surrounding whitespace`);
      return '';
    }
    if (PLACEHOLDER.test(v)) problems.push(`${path} is still a placeholder`);
    else if (shape && !shape.test(v)) problems.push(`${path} ${why ?? 'is malformed'}`);
    return v;
  };
  const count = (path: string, min: number, max = Infinity): number => {
    const v = at(path);
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      problems.push(max === Infinity ? `${path} must be an integer of at least ${min}` : `${path} must be an integer from ${min} to ${max}`);
      return min;
    }
    return v;
  };
  const https = (path: string, allowLoopbackHttp: boolean): string => {
    const v = text(path);
    if (!v || PLACEHOLDER.test(v)) return v;
    let url: URL;
    try {
      url = new URL(v);
    } catch {
      problems.push(`${path} is not a URL`);
      return v;
    }
    const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(allowLoopbackHttp && url.protocol === 'http:' && loopback)) {
      problems.push(`${path} must be an https URL`);
    }
    if (url.username || url.password || url.search || url.hash) problems.push(`${path} must not carry credentials, a query or a fragment`);
    return v.replace(/\/+$/, '');
  };
  const amounts = (path: string): ManagedRunnerResourceAmounts => ({
    requests: { cpu: text(`${path}.requests.cpu`, QUANTITY, 'is not a quantity'), memory: text(`${path}.requests.memory`, QUANTITY, 'is not a quantity') },
    limits: { cpu: text(`${path}.limits.cpu`, QUANTITY, 'is not a quantity'), memory: text(`${path}.limits.memory`, QUANTITY, 'is not a quantity') },
  });

  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, problems: ['the profile must be a JSON object'] };
  // The backend decides the shape of everything else, so it is settled first, and alone.
  const backend = at('backend');
  if (backend === 'docker') return parseDockerRunnerProfile(value as Record<string, unknown>);
  if (backend !== undefined && backend !== 'kubernetes') {
    return { ok: false, problems: [`backend must be one of ${MANAGED_RUNNER_BACKENDS.map((name) => JSON.stringify(name)).join(', ')}, or absent for "kubernetes"`] };
  }
  if (at('schemaVersion') !== 1) problems.push('schemaVersion must be 1');
  if (at('valueKind') !== 'actual') problems.push('valueKind must be "actual": an example profile authorizes nothing');

  const kubeconfig = text('kubernetes.kubeconfig');
  if (kubeconfig && !isAbsolute(kubeconfig)) problems.push('kubernetes.kubeconfig must be an absolute path');
  const backoff = backoffOf(count, problems);

  const profile: ManagedRunnerProfile = {
    schemaVersion: 1,
    valueKind: 'actual',
    ...(backend === 'kubernetes' ? { backend } : {}),
    environmentId: text('environmentId', DNS_LABEL, 'must be a DNS label (a Kubernetes label value)'),
    clusterKey: text('clusterKey'),
    resourceProfileId: text('resourceProfileId'),
    kubernetes: {
      kubeconfig,
      context: text('kubernetes.context'),
      apiServer: https('kubernetes.apiServer', false),
      namespace: text('kubernetes.namespace', DNS_LABEL, 'must be a DNS label'),
    },
    storage: {
      className: text('storage.className', DNS_SUBDOMAIN, 'must be a DNS subdomain'),
      ...(at('storage.previousClassNames') === undefined
        ? {}
        : { previousClassNames: previousStorageClassesOf(at('storage.previousClassNames'), at('storage.className'), problems) }),
      capacity: text('storage.capacity', QUANTITY, 'is not a quantity'),
      diskGiBPerCore: at('storage.diskGiBPerCore') === undefined
        ? MANAGED_RUNNER_DISK_GIB_PER_CORE
        : count('storage.diskGiBPerCore', 1, MANAGED_RUNNER_DISK_GIB_PER_CORE_MAX),
    },
    ...(at('files') === undefined ? {} : { files: { namespace: text('files.namespace', DNS_LABEL, 'must be a DNS label') } }),
    ...(at('volumePool') === undefined ? {} : { volumePool: { size: count('volumePool.size', 0, MANAGED_VOLUME_POOL_MAX) } }),
    ...(at('sandbox') === undefined ? {} : { sandbox: sandboxOf(text, https, at, problems) }),
    ...(at('services') === undefined ? {} : { services: servicesOf(text, https, at, problems) }),
    runner: {
      ...(at('runner.vm') === undefined ? {} : { vm: parseVm(at('runner.vm'), problems) }),
      image: text('runner.image', PINNED_IMAGE, 'must be pinned by digest (<repository>@sha256:<64 hex>)'),
      ...(at('runner.previousImage') !== undefined
        ? { previousImage: text('runner.previousImage', PINNED_IMAGE, 'must be pinned by digest (<repository>@sha256:<64 hex>)') }
        : {}),
      ...(at('runner.imageRevision') !== undefined
        ? { imageRevision: text('runner.imageRevision', SOURCE_REVISION, 'must be a git commit SHA (7 to 40 lowercase hex)') }
        : {}),
      ...(at('runner.imageVersion') !== undefined
        ? { imageVersion: text('runner.imageVersion', RELEASE_VERSION, 'must be a release version, such as 0.1.261-beta.83') }
        : {}),
      ...(at('runner.stableImage') !== undefined
        ? { stableImage: text('runner.stableImage', PINNED_IMAGE, 'must be pinned by digest (<repository>@sha256:<64 hex>)') }
        : {}),
      ...(at('runner.stableImageRevision') !== undefined
        ? { stableImageRevision: text('runner.stableImageRevision', SOURCE_REVISION, 'must be a git commit SHA (7 to 40 lowercase hex)') }
        : {}),
      ...(at('runner.stableImageVersion') !== undefined
        ? {
            stableImageVersion:
              at('runner.stableImagePinned') === true
                ? text('runner.stableImageVersion', RELEASE_VERSION, 'must be a release version, such as 0.2.0 or 0.2.2-beta.17')
                : text('runner.stableImageVersion', STABLE_RELEASE_VERSION, 'must be a stable release version, such as 0.2.0 (a prerelease only with runner.stableImagePinned)'),
          }
        : {}),
      ...(at('runner.stableImagePinned') === true ? { stableImagePinned: true } : {}),
      serverUrl: https('runner.serverUrl', true),
      ...(at('runner.hostAliases') !== undefined ? { hostAliases: hostAliasesOf(at('runner.hostAliases'), at('runner.serverUrl'), problems) } : {}),
      maxConcurrent: count('runner.maxConcurrent', 1),
      tmpSizeLimit: text('runner.tmpSizeLimit', QUANTITY, 'is not a quantity'),
      resources: { runner: amounts('runner.resources.runner'), init: amounts('runner.resources.init') },
    },
    admission: {
      managerUsername: text('admission.managerUsername'),
      webhookTokenSha256: text('admission.webhookTokenSha256', SHA256_HEX, 'must be the 64 lowercase hex digits of a SHA-256'),
    },
    capacity: {
      ...(at('capacity.compute') === undefined ? {} : {
        compute: {
          cpu: text('capacity.compute.cpu', QUANTITY, 'is not a quantity'),
          memory: text('capacity.compute.memory', QUANTITY, 'is not a quantity'),
          ephemeralStorage: text('capacity.compute.ephemeralStorage', QUANTITY, 'is not a quantity'),
          pods: count('capacity.compute.pods', 1, 100_000),
          attachments: count('capacity.compute.attachments', 1, 100_000),
          ...(at('capacity.compute.kvmSlots') === undefined ? {} : { kvmSlots: count('capacity.compute.kvmSlots', 0, 100_000) }),
        },
      }),
      ...(at('capacity.storage') === undefined ? {} : {
        storage: {
          usable: text('capacity.storage.usable', QUANTITY, 'is not a quantity'),
          headroom: text('capacity.storage.headroom', QUANTITY, 'is not a quantity'),
        },
      }),
      ...(at('capacity.maxActiveUsers') === undefined ? {} : { maxActiveUsers: count('capacity.maxActiveUsers', 1, 100_000) }),
    },
    lifecycle: lifecycleOf(count, backoff),
  };
  const pinned = at('runner.stableImagePinned');
  if (pinned !== undefined && typeof pinned !== 'boolean') problems.push('runner.stableImagePinned must be true or false');
  for (const field of ['stableImageRevision', 'stableImageVersion', 'stableImagePinned'] as const) {
    if (at(`runner.${field}`) !== undefined && at('runner.stableImage') === undefined) problems.push(`runner.${field} is given without runner.stableImage`);
  }
  // The mount credential never enters the runner's namespace (§4.3): its Secret lives where only the plugin reads it.
  if (profile.files && profile.files.namespace === profile.kubernetes.namespace) {
    problems.push("files.namespace must not be kubernetes.namespace: the mount credential never enters the runner's namespace");
  }
  if (profile.sandbox?.context.namespace === profile.kubernetes.namespace) {
    problems.push("sandbox.context.namespace must not be kubernetes.namespace: sandboxes never share the runners' namespace");
  }
  if (profile.sandbox?.context.username === profile.admission.managerUsername) {
    problems.push("sandbox.context.username must not be admission.managerUsername: the sandbox manager is its own identity (§4.1)");
  }
  if (profile.services) {
    if (!profile.sandbox) {
      problems.push('services requires the sandbox section: hosted services share gVisor, baseImage, storageClass and preview ingress with sandboxes');
    }
    if (profile.services.context.namespace === profile.kubernetes.namespace || profile.services.context.namespace === profile.sandbox?.context.namespace) {
      problems.push("services.context.namespace must not share the runners' or sandboxes' namespace");
    }
    if (profile.services.context.username === profile.admission.managerUsername || profile.services.context.username === profile.sandbox?.context.username) {
      problems.push("services.context.username must not match the runner or sandbox manager's identity");
    }
  }
  if (!problems.length) problems.push(...capacityProblems(profile));
  return problems.length ? { ok: false, problems } : { ok: true, profile };
}

function parseVm(raw: unknown, problems: string[]): ManagedRunnerProfile['runner']['vm'] {
  const invalid = (message: string) => {
    problems.push(`runner.vm.${message}`);
    return { enabled: false } as const;
  };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return invalid('configuration must be an object');
  const vm = raw as Record<string, unknown>;
  if (vm.enabled === false) return { enabled: false };
  if (vm.enabled !== true) return invalid('enabled must be boolean');
  if (typeof vm.image !== 'string' || PLACEHOLDER.test(vm.image) || !PINNED_IMAGE.test(vm.image)) return invalid('image must be pinned by digest');
  const label = /^[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?$/;
  const labelKey = (key: string) => {
    const parts = key.split('/');
    const name = parts.pop()!;
    return parts.length <= 1 && (!parts.length || (parts[0].length <= 253 && DNS_SUBDOMAIN.test(parts[0])))
      && name.length <= 63 && label.test(name);
  };
  const selector = vm.nodeSelector;
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)
      || !Object.keys(selector).length || Object.entries(selector).some(([key, v]) => !labelKey(key) || typeof v !== 'string' || v.length > 63 || !label.test(v))) {
    return invalid('nodeSelector must select the dedicated VM node');
  }
  const tolerations = vm.tolerations ?? [];
  if (!Array.isArray(tolerations) || tolerations.some(t => !t || typeof t !== 'object'
      || typeof t.key !== 'string' || !t.key || t.operator !== 'Equal' || typeof t.value !== 'string'
      || t.effect !== 'NoSchedule' || Object.keys(t).length !== 4)) return invalid('tolerations must be Equal NoSchedule tolerations');
  if (typeof vm.kvmResourceName !== 'string' || !/^[a-z0-9.-]+\/[a-zA-Z0-9_.-]+$/.test(vm.kvmResourceName)
      || /(^|\.)(kubernetes|k8s)\.io\//.test(vm.kvmResourceName)) return invalid('kvmResourceName must be a qualified extended resource');
  if (typeof vm.kvmGid !== 'number' || !Number.isSafeInteger(vm.kvmGid) || vm.kvmGid < 1 || vm.kvmGid > 2147483647) {
    return invalid('kvmGid must be a positive group ID');
  }
  const guestMemoryExtra = vm.guestMemoryExtra ?? '1Gi';
  const podMemoryExtra = vm.podMemoryExtra ?? '512Mi';
  for (const [name, value] of Object.entries({ guestMemoryExtra, podMemoryExtra })) {
    const bytes = typeof value === 'string' ? quantityUnits(value) : null;
    if (bytes === null || bytes < (name === 'podMemoryExtra' ? 256 : 1) * 2 ** 20 || bytes % 2 ** 20 !== 0) {
      return invalid(`${name} must be a positive whole MiB quantity with room for the VM overhead`);
    }
  }
  return {
    enabled: true, image: vm.image, nodeSelector: selector as Record<string, string>,
    tolerations, kvmResourceName: vm.kvmResourceName, kvmGid: vm.kvmGid,
    guestMemoryExtra: guestMemoryExtra as string, podMemoryExtra: podMemoryExtra as string,
  };
}

/** The deployment and the individual runner must both opt in. */
export function selectsVm(profile: AnyManagedRunnerProfile, mapping?: { vmShape?: boolean } | null): boolean {
  return profile.backend !== 'docker' && profile.runner.vm?.enabled === true && mapping?.vmShape === true;
}

type Count = (path: string, min: number, max: number) => number;

/**
 * `runner.hostAliases` (ManagedRunnerProfile['runner']['hostAliases']). The names must cover `runner.serverUrl`'s host,
 * and that URL must be https: with an alias, TLS for the public name is what proves the private address is this
 * deployment. Every problem is reported, not just the first.
 */
function hostAliasesOf(value: unknown, serverUrl: unknown, problems: string[]): ManagedRunnerHostAlias[] {
  const path = 'runner.hostAliases';
  if (!Array.isArray(value) || value.length < 1 || value.length > 4) {
    problems.push(`${path} must be a list of 1 to 4 entries`);
    return [];
  }
  const ips = new Set<string>();
  const names = new Set<string>();
  const aliases: ManagedRunnerHostAlias[] = [];
  value.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      problems.push(`${at} must be an object with exactly ip and hostnames`);
      return;
    }
    const keys = Object.keys(entry).sort();
    if (keys.length !== 2 || keys[0] !== 'hostnames' || keys[1] !== 'ip') problems.push(`${at} must have exactly ip and hostnames`);
    const { ip, hostnames } = entry as { ip?: unknown; hostnames?: unknown };
    if (typeof ip !== 'string' || !privateIpv4(ip)) problems.push(`${at}.ip must be a private IPv4 address of this deployment`);
    else if (ips.has(ip)) problems.push(`${path} must not name ${ip} twice`);
    else ips.add(ip);
    if (!Array.isArray(hostnames) || hostnames.length < 1 || hostnames.length > 4) {
      problems.push(`${at}.hostnames must be a list of 1 to 4 names`);
      return;
    }
    hostnames.forEach((name, j) => {
      if (typeof name !== 'string' || PLACEHOLDER.test(name)) problems.push(`${at}.hostnames[${j}] must be a host name, not a placeholder`);
      else if (!DNS_SUBDOMAIN.test(name) || !name.includes('.') || isIP(name)) problems.push(`${at}.hostnames[${j}] must be a lowercase DNS name with a dot, not an address`);
      else if (names.has(name)) problems.push(`${path} must not name ${name} twice`);
      else names.add(name);
    });
    if (typeof ip === 'string') aliases.push({ ip, hostnames: hostnames.filter((name): name is string => typeof name === 'string') });
  });
  let server: URL | null = null;
  try {
    server = typeof serverUrl === 'string' ? new URL(serverUrl) : null;
  } catch {
    server = null;
  }
  if (server) {
    if (server.protocol !== 'https:') {
      problems.push(`${path} needs an https runner.serverUrl: TLS for the public name is what proves the private address is this deployment`);
    }
    if (!names.has(server.hostname)) problems.push(`${path} must name runner.serverUrl's host (${server.hostname}): an alias list that misses the server is a mistake`);
  }
  return aliases;
}

/**
 * Earlier storage classes accepted for existing runners' PVCs/PVs during a storage-class migration.
 * New volumes and the warm volume pool always use `storage.className`.
 */
function previousStorageClassesOf(value: unknown, currentClassName: unknown, problems: string[]): string[] {
  const path = 'storage.previousClassNames';
  if (!Array.isArray(value) || value.length < 1 || value.length > 8) {
    problems.push(`${path} must be a list of 1 to 8 storage class names`);
    return [];
  }
  const seen = new Set<string>();
  const names: string[] = [];
  value.forEach((entry, i) => {
    const at = `${path}[${i}]`;
    if (typeof entry !== 'string' || entry !== entry.trim() || entry === '') {
      problems.push(`${at} must be a non-empty string without surrounding whitespace`);
      return;
    }
    if (PLACEHOLDER.test(entry)) {
      problems.push(`${at} is still a placeholder`);
      return;
    }
    if (!DNS_SUBDOMAIN.test(entry)) {
      problems.push(`${at} must be a DNS subdomain`);
      return;
    }
    if (entry === currentClassName) {
      problems.push(`${at} must not repeat storage.className`);
      return;
    }
    if (seen.has(entry)) {
      problems.push(`${path} must not repeat ${entry}`);
      return;
    }
    seen.add(entry);
    names.push(entry);
  });
  return names;
}

const IPV4_CIDR = /^((25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\.){3}(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])\/([0-9]|[12][0-9]|3[0-2])$/;

/** A public-looking IPv4 address: not private, shared, loopback, link-local, unspecified, multicast or reserved. */
function publicIpv4(address: string): boolean {
  if (isIP(address) !== 4) return false;
  const [a, b] = address.split('.').map(Number);
  if (privateIpv4(address)) return false;
  return !(a === 0 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)));
}

/** The profile's sandbox section (ManagedRunnerSandboxProfile). Every problem is reported, not just the first. */
function sandboxOf(
  text: (path: string, shape?: RegExp, why?: string) => string,
  https: (path: string, allowLoopbackHttp: boolean) => string,
  at: (path: string) => unknown,
  problems: string[],
): ManagedRunnerSandboxProfile {
  const kubeconfig = text('sandbox.context.kubeconfig');
  if (kubeconfig && !isAbsolute(kubeconfig)) problems.push('sandbox.context.kubeconfig must be an absolute path');
  const list = (path: string, min: number, max: number, each: (entry: string) => string | null): string[] => {
    const v = at(path);
    if (!Array.isArray(v) || v.length < min || v.length > max) {
      problems.push(`${path} must be a list of ${min === max ? min : `${min} to ${max}`} entries`);
      return [];
    }
    v.forEach((entry, i) => {
      if (typeof entry !== 'string' || entry !== entry.trim() || entry === '') problems.push(`${path}[${i}] must be a non-empty string without surrounding whitespace`);
      else if (PLACEHOLDER.test(entry)) problems.push(`${path}[${i}] is still a placeholder`);
      else {
        const why = each(entry);
        if (why) problems.push(`${path}[${i}] ${why}`);
      }
    });
    if (new Set(v).size !== v.length) problems.push(`${path} must not repeat an entry`);
    return v.filter((entry): entry is string => typeof entry === 'string');
  };
  const sandbox: ManagedRunnerSandboxProfile = {
    ...(at('sandbox.android') === undefined ? {} : { android: parseAndroidSection(at('sandbox.android')) }),
    ...(at('sandbox.windows') === undefined ? {} : { windows: parseWindowsSection(at('sandbox.windows')) }),
    ...(at('sandbox.macos') === undefined ? {} : { macos: parseMacosSection(at('sandbox.macos')) }),
    context: {
      kubeconfig,
      context: text('sandbox.context.context'),
      apiServer: https('sandbox.context.apiServer', false),
      namespace: text('sandbox.context.namespace', new RegExp(`^${SANDBOX_NAMESPACE}$`), `must be ${SANDBOX_NAMESPACE}`),
      username: text('sandbox.context.username'),
    },
    runtimeClass: text('sandbox.runtimeClass', DNS_SUBDOMAIN, 'must be a DNS subdomain'),
    baseImage: text('sandbox.baseImage', PINNED_IMAGE, 'must be pinned by digest (<repository>@sha256:<64 hex>)'),
    defaultImage: parseSandboxDefaultImage(at('sandbox.defaultImage'), problems),
    storageClass: text('sandbox.storageClass', new RegExp(`^${SANDBOX_STORAGE_CLASS}$`), `must be ${SANDBOX_STORAGE_CLASS}`),
    sandboxBlockedCidrs: list('sandbox.sandboxBlockedCidrs', 1, 256, (entry) => (IPV4_CIDR.test(entry) ? null : 'is not an IPv4 CIDR (a.b.c.d/n)')),
    sandboxProbeTargets: list('sandbox.sandboxProbeTargets', 1, 64, (entry) => {
      const colon = entry.lastIndexOf(':');
      const host = entry.slice(0, colon);
      const port = entry.slice(colon + 1);
      if (colon <= 0 || !/^[0-9]{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65_535) return 'is not host:port with a port from 1 to 65535';
      if (!privateHost(host) && !privateIpv4(host)) return 'must name a private, loopback or link-local address: a probe target is inside the refused ranges';
      return null;
    }),
    sandboxResolvers: list('sandbox.sandboxResolvers', 1, 3, (entry) => (publicIpv4(entry) ? null : 'is not a public IPv4 address')),
  };
  const clusterDns = at('sandbox.clusterDns');
  if (clusterDns !== undefined) {
    const match = typeof clusterDns === 'string' ? /^(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})$/.exec(clusterDns) : null;
    if (!match || !privateIpv4(match[1]) || Number(match[2]) < 1 || Number(match[2]) > 65_535) {
      problems.push('sandbox.clusterDns must be the cluster DNS service as a private IPv4 address and port (a.b.c.d:53)');
    } else {
      sandbox.clusterDns = clusterDns as string;
    }
  }
  const mountDirect = at('sandbox.mountDirect');
  if (mountDirect !== undefined && typeof mountDirect !== 'boolean') problems.push('sandbox.mountDirect must be true or false');
  else if (mountDirect === true) sandbox.mountDirect = true;
  const preview = previewOf(text, at, problems);
  const deadlines = parseSandboxDeadlines(at('sandbox.deadlines'), problems);
  // The sandboxes' totals are the namespace's ResourceQuota, which the operator sets and Orbit never reads (§5): a
  // budget left in the profile would look like a limit Orbit keeps, and it keeps none.
  if (at('sandbox.budget') !== undefined) {
    problems.push("sandbox.budget is not read: the sandboxes' totals are the ResourceQuota sandbox-budget in orbit-cloud-sandboxes, which the operator sets (deploy/managed-runner/sandbox/README.md); remove it");
  }
  const sizes = parseSandboxSizes(at('sandbox.sizes'), problems);
  return { ...sandbox, ...(preview === undefined ? {} : { preview }), ...(deadlines === undefined ? {} : { deadlines }), ...(sizes === undefined ? {} : { sizes }) };
}

/**
 * The sandbox preview section (ManagedRunnerSandboxPreviewProfile, docs/cloud-services-design.md §2–§3).
 * Absent: no previews in this environment. Present, every field is required and checked; an unknown field
 * is refused rather than ignored, so a misspelled key cannot silently disable previews.
 */
function previewOf(
  text: (path: string, shape?: RegExp, why?: string) => string,
  at: (path: string) => unknown,
  problems: string[],
): ManagedRunnerSandboxPreviewProfile | undefined {
  if (at('sandbox.preview') === undefined) return undefined;
  const value = at('sandbox.preview');
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push('sandbox.preview must be an object with domain, edgeNamespace, hmacKey and edgePublicKey');
    return undefined;
  }
  const allowed = new Set(['domain', 'edgeNamespace', 'hmacKey', 'edgePublicKey']);
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (!allowed.has(key)) problems.push(`sandbox.preview.${key} is not a preview field: want one of domain, edgeNamespace, hmacKey, edgePublicKey`);
  }
  const domain = text('sandbox.preview.domain', DNS_SUBDOMAIN, 'must be a DNS subdomain');
  if (domain && !domain.includes('.')) problems.push('sandbox.preview.domain must name a registrable domain with a dot (e.g. orbitd.app), never a bare label');
  if (domain && /(^|\.)orbitd\.io$/.test(domain)) problems.push('sandbox.preview.domain must not be orbitd.io: tenant content is never served from orbitd.io');
  const edgeNamespace = text('sandbox.preview.edgeNamespace', DNS_LABEL, 'must be a DNS label');
  const hmacKey = text('sandbox.preview.hmacKey', SHA256_HEX, 'must be the 64 lowercase hex digits of a 256-bit HMAC key');
  const edgePublicKey = text('sandbox.preview.edgePublicKey', SHA256_HEX, 'must be the 64 lowercase hex digits of the edge Ed25519 public key');
  return { domain, edgeNamespace, hmacKey, edgePublicKey };
}

/** The profile's hosted services section (ManagedRunnerServicesProfile, milestone S1). */
function servicesOf(
  text: (path: string, shape?: RegExp, why?: string) => string,
  https: (path: string, allowLoopbackHttp: boolean) => string,
  at: (path: string) => unknown,
  problems: string[],
): ManagedRunnerServicesProfile {
  const kubeconfig = text('services.context.kubeconfig');
  if (kubeconfig && !isAbsolute(kubeconfig)) problems.push('services.context.kubeconfig must be an absolute path');
  if (at('services.budget') !== undefined) {
    problems.push("services.budget is not read: the services' totals are the ResourceQuota service-budget in orbit-cloud-services, which the operator sets (deploy/managed-runner/services/README.md); remove it");
  }
  return {
    context: {
      kubeconfig,
      context: text('services.context.context'),
      apiServer: https('services.context.apiServer', false),
      namespace: text('services.context.namespace', new RegExp(`^${SERVICE_NAMESPACE}$`), `must be ${SERVICE_NAMESPACE}`),
      username: text('services.context.username'),
    },
  };
}

/** The retry backoff of the lifecycle, read first: its two bounds are compared before the rest. */
function backoffOf(count: Count, problems: string[]): { backoffBaseSeconds: number; backoffMaxSeconds: number } {
  const backoffBaseSeconds = count('lifecycle.backoffBaseSeconds', 1, 3600);
  const backoffMaxSeconds = count('lifecycle.backoffMaxSeconds', 1, 86_400);
  if (backoffMaxSeconds < backoffBaseSeconds) problems.push('lifecycle.backoffMaxSeconds must not be below lifecycle.backoffBaseSeconds');
  return { backoffBaseSeconds, backoffMaxSeconds };
}

/** Every lifecycle budget, with the same bounds for every backend. */
function lifecycleOf(count: Count, { backoffBaseSeconds, backoffMaxSeconds }: ReturnType<typeof backoffOf>): ManagedRunnerProfile['lifecycle'] {
  return {
    maxAttempts: count('lifecycle.maxAttempts', 1, 100),
    backoffBaseSeconds,
    backoffMaxSeconds,
    startupDeadlineSeconds: count('lifecycle.startupDeadlineSeconds', 30, 86_400),
    requestTimeoutSeconds: count('lifecycle.requestTimeoutSeconds', 1, 300),
    leaseSeconds: count('lifecycle.leaseSeconds', 5, 3600),
    pollIntervalSeconds: count('lifecycle.pollIntervalSeconds', 1, 3600),
    heartbeatFreshSeconds: count('lifecycle.heartbeatFreshSeconds', 30, 3600),
    idleSeconds: count('lifecycle.idleSeconds', 60, 604_800),
    capacityRetrySeconds: count('lifecycle.capacityRetrySeconds', 5, 3600),
    drainSeconds: count('lifecycle.drainSeconds', 60, 86_400),
  };
}

/** A host name that never leaves the host's container network: a private, loopback or link-local IP literal, or a single label. */
function privateHost(hostname: string): boolean {
  const bare = hostname.replace(/^\[|\]$/g, '');
  const kind = isIP(bare);
  if (kind === 0) return /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(bare);
  if (kind === 4) {
    const [a, b] = bare.split('.').map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
  }
  const lower = bare.toLowerCase();
  return lower === '::1' || /^f[cd]/.test(lower) || /^fe[89ab]/.test(lower);
}

/**
 * The Docker backend's profile (DockerRunnerProfile). Every problem is reported, not just the first.
 * The lifecycle is the Kubernetes profile's, with the same bounds; the capacity budget is optional
 * dimension by dimension, and what it does not state is derived from the host (docker-backend.ts).
 */
function parseDockerRunnerProfile(value: Record<string, unknown>): ManagedRunnerProfileResult {
  const problems: string[] = [];
  const at = (path: string): unknown =>
    path.split('.').reduce<unknown>((node, key) => (node && typeof node === 'object' ? (node as Record<string, unknown>)[key] : undefined), value);
  const has = (path: string) => at(path) !== undefined;
  const text = (path: string, shape?: RegExp, why?: string): string => {
    const v = at(path);
    if (typeof v !== 'string' || v.trim() === '' || v !== v.trim()) {
      problems.push(`${path} must be a non-empty string without surrounding whitespace`);
      return '';
    }
    if (PLACEHOLDER.test(v)) problems.push(`${path} is still a placeholder`);
    else if (shape && !shape.test(v)) problems.push(`${path} ${why ?? 'is malformed'}`);
    return v;
  };
  const count = (path: string, min: number, max = Infinity): number => {
    const v = at(path);
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
      problems.push(max === Infinity ? `${path} must be an integer of at least ${min}` : `${path} must be an integer from ${min} to ${max}`);
      return min;
    }
    return v;
  };
  const fraction = (path: string): number | undefined => {
    if (!has(path)) return undefined;
    const v = at(path);
    if (typeof v !== 'number' || !(v >= 0 && v <= 0.9)) {
      problems.push(`${path} must be a fraction from 0 to 0.9`);
      return undefined;
    }
    return v;
  };
  const absolute = (path: string): string => {
    const v = text(path);
    if (v && !PLACEHOLDER.test(v) && !isAbsolute(v)) problems.push(`${path} must be an absolute path`);
    return v;
  };

  if (at('schemaVersion') !== 1) problems.push('schemaVersion must be 1');
  if (at('valueKind') !== 'actual') problems.push('valueKind must be "actual": an example profile authorizes nothing');
  for (const section of ['kubernetes', 'admission', 'files']) {
    if (has(section)) problems.push(`${section} belongs to the kubernetes backend; a docker profile does not name it`);
  }
  if (has('runner.hostAliases')) problems.push('runner.hostAliases belongs to the kubernetes backend; the Docker channel gives a runner no host entries');

  // The channel: a unix socket, HTTP on a loopback address, or HTTP on a private IPv4 address of
  // another machine (remote). Never Docker's own socket.
  const channelAt = (prefix: string): DockerChannelHost['channel'] => {
    const socketPath = at(`${prefix}.socketPath`);
    const channelUrl = at(`${prefix}.url`);
    if ((socketPath === undefined) === (channelUrl === undefined)) {
      problems.push(`${prefix} must name exactly one of socketPath or url`);
      return { socketPath: '' };
    }
    if (socketPath !== undefined) {
      const path = absolute(`${prefix}.socketPath`);
      if (/docker\.sock$/.test(path)) problems.push(`${prefix}.socketPath must be the channel's socket, never Docker's own`);
      return { socketPath: path };
    }
    const url = text(`${prefix}.url`);
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'http:' || !(['127.0.0.1', '[::1]'].includes(parsed.hostname) || privateIpv4(parsed.hostname)) || !parsed.port
        || parsed.username || parsed.password || parsed.search || parsed.hash || (parsed.pathname !== '/' && parsed.pathname !== '')) {
        problems.push(`${prefix}.url must be http://127.0.0.1:<port>, http://[::1]:<port>, or http://<private IPv4 of the channel host>:<port>`);
      }
    } catch {
      if (url) problems.push(`${prefix}.url is not a URL`);
    }
    return { url: url.replace(/\/+$/, '') };
  };

  const optionalText = (path: string): string | undefined => (has(path) ? text(path, QUANTITY, 'is not a quantity') : undefined);
  const optionalCount = (path: string, max: number): number | undefined => (has(path) ? count(path, 1, max) : undefined);
  const stated = <T extends object>(object: T): T | undefined => {
    const kept = Object.fromEntries(Object.entries(object).filter(([, v]) => v !== undefined)) as T;
    return Object.keys(kept).length ? kept : undefined;
  };
  const capacityAt = (prefix: string): DockerRunnerProfile['capacity'] => {
    const compute = stated({
      cpu: optionalText(`${prefix}.compute.cpu`),
      memory: optionalText(`${prefix}.compute.memory`),
      ephemeralStorage: optionalText(`${prefix}.compute.ephemeralStorage`),
      pods: optionalCount(`${prefix}.compute.pods`, 100_000),
      attachments: optionalCount(`${prefix}.compute.attachments`, 100_000),
    });
    const storage = stated({ usable: optionalText(`${prefix}.storage.usable`), headroom: optionalText(`${prefix}.storage.headroom`) });
    const reserve = stated({ cpu: fraction(`${prefix}.reserve.cpu`), memory: fraction(`${prefix}.reserve.memory`), disk: fraction(`${prefix}.reserve.disk`) });
    return stated({ compute, storage, maxActiveUsers: optionalCount(`${prefix}.maxActiveUsers`, 100_000), reserve });
  };

  // The hosts: the `docker.hosts` list, or the single channel of `docker.instanceId` / `channel` / `tokenFile`.
  let hosts: DockerRunnerHost[] | undefined;
  let first: DockerChannelHost;
  const instanceShape = [DNS_LABEL, 'must be a DNS label (the label value every managed resource carries)'] as const;
  if (has('docker.hosts')) {
    for (const key of ['instanceId', 'channel', 'tokenFile']) {
      if (has(`docker.${key}`)) problems.push(`docker.${key} belongs in each entry of docker.hosts; a profile names either docker.hosts or one channel`);
    }
    const list = at('docker.hosts');
    if (!Array.isArray(list) || list.length === 0) {
      problems.push('docker.hosts must be a non-empty list');
      hosts = [];
    } else {
      hosts = list.map((_, i) => {
        const prefix = `docker.hosts.${i}`;
        const channel = channelAt(`${prefix}.channel`);
        const draining = at(`${prefix}.draining`);
        if (draining !== undefined && typeof draining !== 'boolean') problems.push(`${prefix}.draining must be true or false`);
        const capacity = has(`${prefix}.capacity`) ? capacityAt(`${prefix}.capacity`) : undefined;
        return {
          instanceId: text(`${prefix}.instanceId`, ...instanceShape),
          channel,
          tokenFile: absolute(`${prefix}.tokenFile`),
          remote: remoteChannel(channel),
          draining: draining === true,
          ...(capacity ? { capacity } : {}),
        };
      });
      const seen = new Set<string>();
      for (const host of hosts) {
        if (host.instanceId && seen.has(host.instanceId)) problems.push(`docker.hosts names instance ${host.instanceId} twice: each host is its own instance`);
        seen.add(host.instanceId);
      }
    }
    first = hosts[0] ? { instanceId: hosts[0].instanceId, channel: hosts[0].channel, tokenFile: hosts[0].tokenFile } : { instanceId: '', channel: { socketPath: '' }, tokenFile: '' };
  } else {
    first = {
      instanceId: text('docker.instanceId', ...instanceShape),
      channel: channelAt('docker.channel'),
      tokenFile: absolute('docker.tokenFile'),
    };
  }
  const remote = hosts ? hosts.some((host) => host.remote) : remoteChannel(first.channel);

  const serverUrl = text('runner.serverUrl');
  if (serverUrl && !PLACEHOLDER.test(serverUrl)) {
    try {
      const url = new URL(serverUrl);
      const loopback = ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname);
      if (remote && url.protocol !== 'https:') {
        problems.push('runner.serverUrl must be an https URL when a channel host is remote: its runners reach the server over the internet');
      } else if (url.protocol !== 'https:' && !(url.protocol === 'http:' && (loopback || privateHost(url.hostname)))) {
        problems.push('runner.serverUrl must be an https URL, or http to a loopback or private address of the host\'s container network');
      }
      if (url.username || url.password || url.search || url.hash) problems.push('runner.serverUrl must not carry credentials, a query or a fragment');
    } catch {
      problems.push('runner.serverUrl is not a URL');
    }
  }

  const backoff = backoffOf(count, problems);
  const capacity = capacityAt('capacity');
  const image = at('runner.image') === DOCKER_IMAGE_FROM_CHANNEL && remote
    ? DOCKER_IMAGE_FROM_CHANNEL
    : text('runner.image', LOCAL_IMAGE_ID, `must be the local image ID of the managed runner image (sha256:<64 hex>)${remote ? ', or "channel"' : ''}`);
  if (at('runner.image') === DOCKER_IMAGE_FROM_CHANNEL && !remote) problems.push('runner.image may be "channel" only on a profile with a remote channel host');

  const profile: DockerRunnerProfile = {
    schemaVersion: 1,
    valueKind: 'actual',
    backend: 'docker',
    environmentId: text('environmentId', DNS_LABEL, 'must be a DNS label'),
    clusterKey: text('clusterKey'),
    resourceProfileId: text('resourceProfileId'),
    docker: { ...first, ...(hosts ? { hosts } : {}) },
    storage: { capacity: text('storage.capacity', QUANTITY, 'is not a quantity') },
    runner: {
      image,
      serverUrl: serverUrl.replace(/\/+$/, ''),
      maxConcurrent: count('runner.maxConcurrent', 1),
      tmpSizeLimit: text('runner.tmpSizeLimit', QUANTITY, 'is not a quantity'),
      resources: {
        cpu: text('runner.resources.cpu', QUANTITY, 'is not a quantity'),
        memory: text('runner.resources.memory', QUANTITY, 'is not a quantity'),
        pids: count('runner.resources.pids', 16, 1_000_000),
      },
    },
    ...(capacity ? { capacity } : {}),
    lifecycle: lifecycleOf(count, backoff),
  };
  if (!problems.length) problems.push(...dockerAmountProblems(profile));
  return problems.length ? { ok: false, problems } : { ok: true, profile };
}

/**
 * The Docker profile's amounts: countable. `runner.tmpSizeLimit` is no longer held against `runner.resources.memory`:
 * /tmp is on the data volume, not a tmpfs in the container's memory.
 */
function dockerAmountProblems(profile: DockerRunnerProfile): string[] {
  const problems: string[] = [];
  const quantities: Array<[string, string | undefined, 'unit' | 'milli']> = [
    ['runner.resources.cpu', profile.runner.resources.cpu, 'milli'],
    ['runner.resources.memory', profile.runner.resources.memory, 'unit'],
    ['runner.tmpSizeLimit', profile.runner.tmpSizeLimit, 'unit'],
    ['storage.capacity', profile.storage.capacity, 'unit'],
    ['capacity.compute.cpu', profile.capacity?.compute?.cpu, 'milli'],
    ['capacity.compute.memory', profile.capacity?.compute?.memory, 'unit'],
    ['capacity.compute.ephemeralStorage', profile.capacity?.compute?.ephemeralStorage, 'unit'],
    ['capacity.storage.usable', profile.capacity?.storage?.usable, 'unit'],
    ['capacity.storage.headroom', profile.capacity?.storage?.headroom, 'unit'],
  ];
  profile.docker.hosts?.forEach((host, i) => {
    const prefix = `docker.hosts.${i}.capacity`;
    quantities.push(
      [`${prefix}.compute.cpu`, host.capacity?.compute?.cpu, 'milli'],
      [`${prefix}.compute.memory`, host.capacity?.compute?.memory, 'unit'],
      [`${prefix}.compute.ephemeralStorage`, host.capacity?.compute?.ephemeralStorage, 'unit'],
      [`${prefix}.storage.usable`, host.capacity?.storage?.usable, 'unit'],
      [`${prefix}.storage.headroom`, host.capacity?.storage?.headroom, 'unit'],
    );
  });
  for (const [path, quantity, scale] of quantities) {
    if (quantity !== undefined && !quantityUnits(quantity, scale)) problems.push(`${path} must be a positive quantity small enough to count exactly`);
  }
  return problems;
}

/**
 * A budget no runner fits in admits nobody, and a headroom as large as the pool leaves no room for
 * any volume: both are configuration errors, reported rather than discovered as an endless wait.
 */
function capacityProblems(profile: ManagedRunnerProfile): string[] {
  const problems: string[] = [];
  for (const [path, quantity] of [
    ...(profile.capacity.compute ? [
      ['capacity.compute.cpu', profile.capacity.compute.cpu],
      ['capacity.compute.memory', profile.capacity.compute.memory],
      ['capacity.compute.ephemeralStorage', profile.capacity.compute.ephemeralStorage],
    ] as const : []),
    ...(profile.capacity.storage ? [
      ['capacity.storage.usable', profile.capacity.storage.usable],
      ['capacity.storage.headroom', profile.capacity.storage.headroom],
    ] as const : []),
    ['storage.capacity', profile.storage.capacity],
    ['runner.tmpSizeLimit', profile.runner.tmpSizeLimit],
  ] as const) {
    if (quantityUnits(quantity, path === 'capacity.compute.cpu' ? 'milli' : 'unit') === null) problems.push(`${path} is too large to count exactly`);
  }
  for (const [path, quantity] of [
    ['runner.resources.runner.requests.cpu', profile.runner.resources.runner.requests.cpu],
    ['runner.resources.init.requests.cpu', profile.runner.resources.init.requests.cpu],
    ['runner.resources.runner.limits.cpu', profile.runner.resources.runner.limits.cpu],
  ] as const) {
    if (quantityUnits(quantity, 'milli') === null) problems.push(`${path} is too large to count exactly`);
  }
  for (const [path, quantity] of [
    ['runner.resources.runner.requests.memory', profile.runner.resources.runner.requests.memory],
    ['runner.resources.init.requests.memory', profile.runner.resources.init.requests.memory],
    ['runner.resources.runner.limits.memory', profile.runner.resources.runner.limits.memory],
  ] as const) {
    if (quantityUnits(quantity) === null) problems.push(`${path} is too large to count exactly`);
  }
  if (problems.length) return problems;
  const budget = capacityBudget(profile);
  if (profile.runner.vm?.enabled && !budget.kvmSlots) problems.push('capacity.compute.kvmSlots is required when runner.vm is enabled');
  const compute = computeShare(profile);
  // One volume of the profile's default size: what a runner with no size of its own reserves.
  const storage = storageShare(profile);
  if (budget.storageHeadroomBytes >= budget.storageUsableBytes) problems.push('capacity.storage.headroom must be below capacity.storage.usable');
  if (compute.cpuMillis > budget.cpuMillis) problems.push('capacity.compute.cpu is below one runner Pod\'s CPU request');
  if (compute.memoryBytes > budget.memoryBytes) problems.push('capacity.compute.memory is below one runner Pod\'s memory request');
  if (compute.ephemeralBytes > budget.ephemeralBytes) problems.push('capacity.compute.ephemeralStorage is below one runner Pod\'s runner.tmpSizeLimit');
  if (storage.durableBytes > budget.storageUsableBytes - budget.storageHeadroomBytes) {
    problems.push('capacity.storage.usable less capacity.storage.headroom is below one data volume (the default size\'s cores × storage.diskGiBPerCore, at least storage.capacity)');
  }
  return problems;
}

/** Read and validate the profile at `path`. Nothing is read when no path is configured. */
export function loadManagedRunnerProfile(
  path: string | undefined,
  readFile: (path: string) => string = (p) => readFileSync(p, 'utf8'),
): ManagedRunnerProfileResult {
  if (!path || !path.trim()) return { ok: false, problems: [`${MANAGED_RUNNERS_PROFILE_ENV} names no profile file`] };
  if (!isAbsolute(path)) return { ok: false, problems: [`${MANAGED_RUNNERS_PROFILE_ENV} must be an absolute path`] };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFile(path));
  } catch (error) {
    return { ok: false, problems: [`the profile at ${path} could not be read as JSON: ${(error as Error).message}`] };
  }
  return parseManagedRunnerProfile(parsed);
}
