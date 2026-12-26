import { createHash } from 'node:crypto';

import type { ManagedRunnerProfile, ManagedRunnerSandboxProfile, ManagedRunnerServicesProfile } from '../managed-runners/managed-runner-profile';

/** The Kubernetes identity the fake cluster gives the manager's client, and the profile admits. */
export const TEST_MANAGER_USERNAME = 'system:serviceaccount:orbit-cloud-test:orbit-runner-manager';
/** The bearer token a test plays the API server with when it calls the admission webhook. */
export const TEST_ADMISSION_WEBHOOK_TOKEN = 'test-admission-webhook-token';

export const TEST_VM_CONFIG = {
  enabled: true,
  image: `registry.invalid/orbit-vm-runner@sha256:${'b'.repeat(64)}`,
  nodeSelector: { 'orbit.dev/vm-runner': 'true' },
  tolerations: [{ key: 'orbit.dev/vm-runner', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
  kvmResourceName: 'devices.kubevirt.io/kvm', kvmGid: 105,
  guestMemoryExtra: '1Gi', podMemoryExtra: '512Mi',
} satisfies import('../managed-runners/managed-runner-profile').ManagedRunnerVmConfig;

/**
 * A complete, valid managed runner profile for tests. Every host is under `.invalid`, which never
 * resolves, and the kubeconfig path names nothing: a test that reached a real client would fail at
 * once rather than find a cluster.
 */
export function testManagedRunnerProfile(overrides: {
  lifecycle?: Partial<ManagedRunnerProfile['lifecycle']>;
  capacity?: Partial<ManagedRunnerProfile['capacity']>;
  /** Another cluster key is another capacity pool: a test with a budget of its own names one. */
  clusterKey?: string;
  /** The Drive: runner Pods receive it, and the manager writes mount Secrets in `orbit-drive-test`. */
  files?: boolean;
  /** Orbit Cloud sandboxes (docs/sandbox-design.md): the profile carries the sandbox section. */
  sandbox?: boolean;
  /** Orbit Cloud hosted services (docs/cloud-services-design.md): the profile carries the services section (implies sandbox). */
  services?: boolean;
  /** A runner's volume per core. Default 10, so the profile's 2 cores are its 20 GiB floor, as before volumes followed CPU. */
  diskGiBPerCore?: number;
} = {}): ManagedRunnerProfile {
  return {
    schemaVersion: 1,
    valueKind: 'actual',
    environmentId: 'orbit-mr-fake',
    clusterKey: overrides.clusterKey ?? 'fake-cluster',
    resourceProfileId: 'invited-test-v1',
    kubernetes: {
      kubeconfig: '/nonexistent/orbit-cloud-runner-test/kubeconfig.json',
      context: 'orbit-fake',
      apiServer: 'https://kube.invalid:6443',
      namespace: 'orbit-cloud-test',
    },
    storage: { className: 'runner-data', capacity: '20Gi', diskGiBPerCore: overrides.diskGiBPerCore ?? 10 },
    ...(overrides.files ? { files: { namespace: 'orbit-drive-test' } } : {}),
    ...(overrides.sandbox || overrides.services ? { sandbox: testSandboxProfile() } : {}),
    ...(overrides.services ? { services: testServicesProfile() } : {}),
    runner: {
      image: `registry.invalid/orbit-cloud-runner@sha256:${'a'.repeat(64)}`,
      serverUrl: 'https://orbit.invalid',
      maxConcurrent: 2,
      tmpSizeLimit: '2Gi',
      resources: {
        runner: { requests: { cpu: '1000m', memory: '2Gi' }, limits: { cpu: '2000m', memory: '4Gi' } },
        init: { requests: { cpu: '100m', memory: '64Mi' }, limits: { cpu: '200m', memory: '128Mi' } },
      },
    },
    admission: {
      managerUsername: TEST_MANAGER_USERNAME,
      webhookTokenSha256: createHash('sha256').update(TEST_ADMISSION_WEBHOOK_TOKEN).digest('hex'),
    },
    // Room for a thousand runners of the Pod above and two thousand of its volumes, in one pool every
    // spec of a database shares: no test outside the capacity ones ever waits for capacity. Those
    // name a budget, and a cluster key, of their own.
    capacity: {
      compute: { cpu: '1000', memory: '2000Gi', ephemeralStorage: '2000Gi', pods: 1000, attachments: 1000 },
      storage: { usable: '41Ti', headroom: '1Ti' },
      maxActiveUsers: 1000,
      ...overrides.capacity,
    },
    lifecycle: {
      maxAttempts: 3,
      backoffBaseSeconds: 5,
      backoffMaxSeconds: 60,
      startupDeadlineSeconds: 600,
      requestTimeoutSeconds: 10,
      leaseSeconds: 30,
      pollIntervalSeconds: 5,
      heartbeatFreshSeconds: 90,
      idleSeconds: 900,
      capacityRetrySeconds: 60,
      drainSeconds: 600,
      ...overrides.lifecycle,
    },
  };
}

/** The sandbox section of a complete test profile: another namespace and identity than the runners', public resolvers. */
export function testSandboxProfile(): ManagedRunnerSandboxProfile {
  return {
    context: {
      kubeconfig: '/nonexistent/orbit-cloud-sandbox-test/kubeconfig.json',
      context: 'orbit-fake',
      apiServer: 'https://kube.invalid:6443',
      namespace: 'orbit-cloud-sandboxes',
      username: 'system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager',
    },
    runtimeClass: 'gvisor',
    baseImage: `registry.invalid/orbit-sandbox-base@sha256:${'b'.repeat(64)}`,
    defaultImage: {
      image: `registry.invalid/orbit-sandbox@sha256:${'e'.repeat(64)}`,
      env: ['PATH=/usr/local/go/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LANG=C.UTF-8'],
      workingDir: '/work',
      sizeBytes: 1_100_000_000,
    },
    storageClass: 'sandbox-data-xfs',
    sandboxBlockedCidrs: ['203.0.113.10/32', '198.51.100.0/24'],
    sandboxProbeTargets: ['10.0.0.1:6443', '192.168.1.5:22', '169.254.169.254:80'],
    sandboxResolvers: ['1.1.1.1', '8.8.8.8'],
    // Preview routes (docs/cloud-services-design.md §2–§3): the dedicated domain, the edge namespace,
    // and the HMAC and Ed25519 keys below. Absent in environments without previews.
    preview: {
      domain: 'preview.invalid',
      edgeNamespace: 'orbit-preview-test',
      hmacKey: 'c'.repeat(64),
      edgePublicKey: 'd'.repeat(64),
    },
    // §6's defaults, written out as an operator would (sandbox-deadlines.ts).
    deadlines: {
      resolvingSeconds: 60,
      provisioningSeconds: 300,
      unpacking: { pullSeconds: 300, megabytesPerSecond: 10 },
      startingSeconds: 300,
      seeding: { stallSeconds: 120, capSeconds: 3600 },
      wakingSeconds: 600,
      stoppingSeconds: 300,
    },
    // Today's per-sandbox sizes, written out as an operator would (sandbox-sizes.ts).
    sizes: {
      cpuMillis: { default: 1000 },
      memoryGiBPerCore: 4,
      diskGiBPerCore: 10,
      ephemeralMiB: 1024,
      cpuRequestFactor: 0.5,
      cpuLimitFactor: 2,
      memoryRequestFactor: 0.5,
    },
  };
}

/** The hosted services section of a complete test profile: dedicated namespace and service-manager identity. */
export function testServicesProfile(): ManagedRunnerServicesProfile {
  return {
    context: {
      kubeconfig: '/nonexistent/orbit-cloud-services-test/kubeconfig.json',
      context: 'orbit-fake',
      apiServer: 'https://kube.invalid:6443',
      namespace: 'orbit-cloud-services',
      username: 'system:serviceaccount:orbit-cloud-services:orbit-service-manager',
    },
  };
}
