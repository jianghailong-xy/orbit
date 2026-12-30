/**
 * Windows sandbox admission (docs/windows-sandbox-design.md §4): the run and canary Pods are exactly the builder's
 * template, a Windows row of the right deployment, profile, digest, reservation and state is the only thing that
 * authorizes a Windows run Pod, and the manager's exec is limited to the `orbit-win-init ctl` allowlist. Every Pod
 * here is the builder's, given the defaults the API server writes before admission (the captured k3s review's), then
 * changed in one way at a time.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedSandboxState } from '@prisma/client';

import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import type { Pod } from './kube-client';
import { decideSandboxPodAdmission, type PodAdmissionDecision, type PodAdmissionRequest, type SandboxAdmissionRow } from './managed-runner-admission';
import { ManagedRunnerAdmissionController } from './managed-runner-admission.controller';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import {
  buildAndroidSandboxRunPod,
  buildSandboxRunPod,
  buildWindowsCanaryPod,
  buildWindowsSandboxRunPod,
  sandboxPodOfName,
  sandboxRunPodName,
  windowsCanaryPodName,
} from './managed-sandbox-pods';
import { isWindowsSandboxPath } from './windows-sandbox-path';

const FIXTURE = JSON.parse(readFileSync(path.join(__dirname, '../../../../src/apiserver/src/managed-runners/managed-sandbox-admission.fixture.json'), 'utf8')) as {
  reviews: Record<string, { request: PodAdmissionRequest }>;
};
const captured = (key: string): PodAdmissionRequest => structuredClone(FIXTURE.reviews[key].request);

const profile = testManagedRunnerProfile({ sandbox: true });
const windows = testWindowsProfile();
const android = testAndroidProfile();
const sandbox = { ...profile.sandbox!, windows, android };
profile.sandbox = sandbox;
const policy = { sandbox, deploymentId: profile.environmentId, enabled: true };
const ID = '0190a3b2-0000-7000-8000-000000000001';
const CANARY = '0190a3b2-0000-7000-8000-0000000000ca';
const IMAGE = windows.profiles['win11-dev'].image;
const APPARMOR_ANNOTATION = 'container.apparmor.security.beta.kubernetes.io/vm';

function windowsRow(state: ManagedSandboxState, over: Partial<SandboxAdmissionRow> = {}): SandboxAdmissionRow {
  return {
    kind: 'WINDOWS', windowsProfile: 'win11-dev', androidProfile: null, id: ID, deploymentId: profile.environmentId,
    imageRef: IMAGE, imageDigest: IMAGE.split('@')[1], pvcName: null, reservedCpu: 2000, reservedMemoryMiB: 8192,
    reservedEphemeralMiB: 16384, reservedPods: 1, reservedDiskGiB: 0, reservedAttachments: 0, state, ...over,
  };
}

/** The Pod as the API server shows it to admission: its spec and container defaults, and the AppArmor annotation it syncs. */
function asAdmitted(pod: Pod, annotate = true): Pod {
  const out = structuredClone(pod);
  const defaults = captured('run').object!.spec as Record<string, unknown>;
  for (const key of ['schedulerName', 'serviceAccountName', 'serviceAccount', 'priority', 'preemptionPolicy', 'tolerations']) {
    if (defaults[key] !== undefined) out.spec[key] = structuredClone(defaults[key]);
  }
  out.spec.securityContext ??= {};
  for (const c of out.spec.containers as Array<Record<string, unknown>>) Object.assign(c, { terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File' });
  if (annotate) out.metadata.annotations = { [APPARMOR_ANNOTATION]: 'localhost/orbit-win-passt' };
  return out;
}

function review(object: Pod, row: SandboxAdmissionRow | null): PodAdmissionDecision {
  return decideSandboxPodAdmission({ ...captured('run'), name: object.metadata.name, object }, row, policy);
}
const runPod = () => asAdmitted(buildWindowsSandboxRunPod(windowsRow('STARTING'), sandbox));
const canaryPod = () => asAdmitted(buildWindowsCanaryPod(CANARY, profile.environmentId, sandbox, windows, 'win11-dev'));
function outcome(decision: PodAdmissionDecision): string {
  return decision.allowed ? 'ADMITTED' : `${decision.code}: ${decision.message}`;
}

test('a 4-core Windows Pod differs from a 2-core one in its resources and the size PID 1 restores, and is admitted for its row alone', () => {
  const four = { reservedCpu: 4000, reservedMemoryMiB: 16384 };
  const pod = buildWindowsSandboxRunPod(windowsRow('STARTING', four), sandbox);
  const expected = structuredClone(buildWindowsSandboxRunPod(windowsRow('STARTING'), sandbox));
  const vm = (expected.spec.containers as Array<{ env: unknown[]; resources: unknown }>)[0];
  vm.env.push({ name: 'ORBIT_WINDOWS_CORES', value: '4' });
  vm.resources = {
    requests: { cpu: '2', memory: '16Gi', 'ephemeral-storage': '16Gi', 'devices.kubevirt.io/kvm': '1' },
    limits: { cpu: '8', memory: '16Gi', 'ephemeral-storage': '16Gi', 'devices.kubevirt.io/kvm': '1' },
  };
  assert.deepEqual(pod, expected);
  assert.equal(outcome(review(asAdmitted(pod), windowsRow('STARTING', four))), 'ADMITTED');
  assert.equal(review(asAdmitted(pod), windowsRow('STARTING')).allowed, false, 'a 2-core row authorizes no 4-core Pod');
  assert.equal(review(runPod(), windowsRow('STARTING', four)).allowed, false, 'nor a 4-core row a 2-core Pod');
  const old = { ...sandbox, windows: { ...windows, profiles: { 'win11-dev': { ...windows.profiles['win11-dev'], cores: [2 as const] } } } };
  assert.throws(() => buildWindowsSandboxRunPod(windowsRow('STARTING', four), old), /differs from the profile/, 'an image without the checkpoint');
});

test('the Windows run Pod is exactly the design\'s template (§4)', () => {
  const pod = buildWindowsSandboxRunPod(windowsRow('STARTING'), sandbox);
  assert.deepEqual(pod, {
    apiVersion: 'v1', kind: 'Pod',
    metadata: {
      namespace: 'orbit-cloud-sandboxes', name: `sandbox-${ID}-run`,
      labels: {
        'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': profile.environmentId, 'orbit.dev/sandbox': ID,
        'orbit.dev/sandbox-pod': 'run', 'orbit.dev/sandbox-kind': 'windows', 'orbit.dev/windows-profile': 'win11-dev',
      },
    },
    spec: {
      nodeSelector: { 'kubernetes.io/hostname': 'worker', 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' },
      restartPolicy: 'Never', terminationGracePeriodSeconds: 30, automountServiceAccountToken: false, enableServiceLinks: false,
      dnsPolicy: 'None', dnsConfig: { nameservers: ['1.1.1.1', '8.8.8.8'] },
      securityContext: { runAsNonRoot: true, runAsUser: 10001, runAsGroup: 10001, fsGroup: 10001, supplementalGroups: [105], seccompProfile: { type: 'RuntimeDefault' } },
      containers: [{
        name: 'vm', image: IMAGE, imagePullPolicy: 'IfNotPresent', command: ['/.orbit/orbit-win-init', 'serve'],
        env: [
          { name: 'ORBIT_SANDBOX_PROBE_TARGETS', value: sandbox.sandboxProbeTargets.join(',') },
          { name: 'ORBIT_SANDBOX_CLUSTER_DNS', value: sandbox.clusterDns ?? '10.43.0.10:53' },
          { name: 'ORBIT_SANDBOX_RESOLVERS', value: '1.1.1.1,8.8.8.8' },
          { name: 'ORBIT_WINDOWS_BOOT_TIMEOUT_SECONDS', value: '60' },
        ],
        resources: {
          requests: { cpu: '2', memory: '8Gi', 'ephemeral-storage': '16Gi', 'devices.kubevirt.io/kvm': '1' },
          limits: { cpu: '4', memory: '8Gi', 'ephemeral-storage': '16Gi', 'devices.kubevirt.io/kvm': '1' },
        },
        securityContext: {
          privileged: false, allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] },
          seccompProfile: { type: 'Localhost', localhostProfile: 'profiles/orbit-win-passt.json' },
          appArmorProfile: { type: 'Localhost', localhostProfile: 'orbit-win-passt' },
        },
        volumeMounts: [{ name: 'scratch', mountPath: '/scratch' }],
      }],
      volumes: [{ name: 'scratch', emptyDir: { sizeLimit: '15Gi' } }],
    },
  });
  assert.equal(JSON.stringify(pod).includes('secret'), false, 'no Secret');
  assert.equal('runtimeClassName' in pod.spec, false, 'runc, the node default');

  const canary = buildWindowsCanaryPod(CANARY, profile.environmentId, sandbox, windows, 'win11-dev');
  assert.equal(canary.metadata.name, `sandbox-windows-canary-${CANARY}`);
  const { 'orbit.dev/sandbox': _id, ...canaryLabels } = { ...pod.metadata.labels, 'orbit.dev/sandbox-pod': 'canary' };
  assert.deepEqual(canary.metadata.labels, canaryLabels, 'no sandbox ID, and the canary Pod label');
  assert.deepEqual((canary.spec.containers as Array<{ command: string[] }>)[0].command, ['/.orbit/orbit-win-init', 'canary']);
  assert.equal(canary.spec.activeDeadlineSeconds, 180);
  const { activeDeadlineSeconds: _deadline, containers: canaryContainers, ...canaryRest } = canary.spec;
  // The canary is a create's default size, 4 cores.
  const { containers: runContainers, ...runRest } = buildWindowsSandboxRunPod(windowsRow('STARTING', { reservedCpu: 4000, reservedMemoryMiB: 16384 }), sandbox).spec;
  assert.deepEqual(canaryRest, runRest, 'the same selector, security, DNS and volume');
  assert.deepEqual({ ...(canaryContainers as object[])[0], command: [] }, { ...(runContainers as object[])[0], command: [] }, 'the same image, env, resources and profiles');
  assert.deepEqual(sandboxPodOfName(canary.metadata.name), { kind: 'canary', id: CANARY });
  assert.equal(windowsCanaryPodName(CANARY), canary.metadata.name);
});

test('the builder refuses a row whose profile, image, digest or reservation is not the profile\'s', () => {
  for (const over of [
    { windowsProfile: 'win2025-dev' }, { windowsProfile: null }, { imageRef: IMAGE.replace('c'.repeat(64), 'd'.repeat(64)) },
    { imageDigest: 'sha256:' + 'd'.repeat(64) }, { reservedCpu: 4000 }, { reservedMemoryMiB: 4096 }, { reservedEphemeralMiB: 8192 },
  ] as Array<Partial<SandboxAdmissionRow>>) {
    assert.throws(() => buildWindowsSandboxRunPod(windowsRow('STARTING', over), sandbox), JSON.stringify(over));
  }
  assert.throws(() => buildWindowsSandboxRunPod(windowsRow('STARTING'), { ...sandbox, windows: { enabled: false } }));
});

test('admission admits the exact run Pod for a STARTING Windows row, or QUEUED from STARTING, and the exact canary', () => {
  assert.deepEqual(review(runPod(), windowsRow('STARTING')), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(review(runPod(), windowsRow('QUEUED', { queuedFrom: 'STARTING' })), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(review(canaryPod(), null), { allowed: true, reason: 'AUTHORIZED' });
  // Without the synced annotation, as an API server that no longer writes it would show it.
  assert.deepEqual(review(asAdmitted(buildWindowsSandboxRunPod(windowsRow('STARTING'), sandbox), false), windowsRow('STARTING')), { allowed: true, reason: 'AUTHORIZED' });
  for (const [what, row] of [
    ['RUNNING', windowsRow('RUNNING')],
    ['SEEDING', windowsRow('SEEDING')],
    ['STOPPING (a reset)', windowsRow('STOPPING')],
    ['QUEUED from WAKING', windowsRow('QUEUED', { queuedFrom: 'WAKING' })],
    ['PURGED', windowsRow('PURGED')],
    ['another deployment', windowsRow('STARTING', { deploymentId: 'other' })],
    ['another id', windowsRow('STARTING', { id: '0190a3b2-0000-7000-8000-000000000002' })],
    ['a volume', windowsRow('STARTING', { pvcName: `sandbox-${ID}` })],
    ['no compute', windowsRow('STARTING', { reservedPods: 0 })],
    ['a disk', windowsRow('STARTING', { reservedDiskGiB: 1 })],
    ['another reservation', windowsRow('STARTING', { reservedCpu: 1000 })],
    ['another digest', windowsRow('STARTING', { imageDigest: 'sha256:' + 'd'.repeat(64) })],
    ['an unknown profile', windowsRow('STARTING', { windowsProfile: 'win2025-dev' })],
    ['no row', null],
  ] as Array<[string, SandboxAdmissionRow | null]>) {
    assert.equal(review(runPod(), row).allowed, false, what);
  }
  assert.equal(decideSandboxPodAdmission({ ...captured('run'), name: runPod().metadata.name, object: runPod() }, windowsRow('STARTING'), { ...policy, enabled: false }).allowed, false, 'switch off');
  assert.equal(decideSandboxPodAdmission({ ...captured('run'), object: runPod(), userInfo: { username: 'system:admin' } }, windowsRow('STARTING'), policy).allowed, false, 'only the manager');
  assert.match(outcome(decideSandboxPodAdmission({ ...captured('run'), object: canaryPod() }, null, { ...policy, sandbox: { ...sandbox, windows: { enabled: false } } })), /^NO_PROFILE: /);
});

/** One change at a time: each is refused for the run Pod and the canary alike. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const NEGATIVE: Array<[string, (pod: any) => void]> = [
  ['privileged', p => { p.spec.containers[0].securityContext.privileged = true; }],
  ['allowPrivilegeEscalation', p => { p.spec.containers[0].securityContext.allowPrivilegeEscalation = true; }],
  ['hostPath /dev/kvm', p => { p.spec.volumes.push({ name: 'kvm', hostPath: { path: '/dev/kvm', type: 'CharDevice' } }); p.spec.containers[0].volumeMounts.push({ name: 'kvm', mountPath: '/dev/kvm' }); }],
  ['hostNetwork', p => { p.spec.hostNetwork = true; }],
  ['hostPID', p => { p.spec.hostPID = true; }],
  ['hostUsers: false', p => { p.spec.hostUsers = false; }],
  ['hostUsers: true', p => { p.spec.hostUsers = true; }],
  ['a sidecar', p => { p.spec.containers.push({ ...structuredClone(p.spec.containers[0]), name: 'sidecar' }); }],
  ['an init container', p => { p.spec.initContainers = [{ ...structuredClone(p.spec.containers[0]), name: 'init' }]; }],
  ['kvm: 2', p => { p.spec.containers[0].resources.requests['devices.kubevirt.io/kvm'] = '2'; p.spec.containers[0].resources.limits['devices.kubevirt.io/kvm'] = '2'; }],
  ['no KVM resource', p => { delete p.spec.containers[0].resources.requests['devices.kubevirt.io/kvm']; delete p.spec.containers[0].resources.limits['devices.kubevirt.io/kvm']; }],
  ['more memory', p => { p.spec.containers[0].resources.limits.memory = '32Gi'; }],
  ['more CPU', p => { p.spec.containers[0].resources.limits.cpu = '16'; }],
  ['a tampered command', p => { p.spec.containers[0].command = ['/bin/sh', '-c', '/.orbit/orbit-win-init serve']; }],
  ['args', p => { p.spec.containers[0].args = ['--debug']; }],
  ['a tampered env value', p => { p.spec.containers[0].env[0].value = '10.0.0.1:6443'; }],
  ['extra env', p => { p.spec.containers[0].env.push({ name: 'ORBIT_DEBUG', value: '1' }); }],
  // orbit-win-init's lab-only clock offset (design §9): a lab may set it, a production Pod never carries it.
  ['the lab clock offset', p => { p.spec.containers[0].env.push({ name: 'ORBIT_WINDOWS_CLOCK_OFFSET_SECONDS', value: '2592000' }); }],
  ['env from a Secret', p => { p.spec.containers[0].envFrom = [{ secretRef: { name: 'adb-key' } }]; }],
  ['an added Secret volume', p => { p.spec.volumes.push({ name: 'key', secret: { secretName: 'win-key' } }); p.spec.containers[0].volumeMounts.push({ name: 'key', mountPath: '/run/key' }); }],
  ['a projected token', p => { p.spec.volumes.push({ name: 'token', projected: { sources: [{ serviceAccountToken: { path: 'token' } }] } }); }],
  ['NET_ADMIN', p => { p.spec.containers[0].securityContext.capabilities.add = ['NET_ADMIN']; }],
  ['SYS_ADMIN', p => { p.spec.containers[0].securityContext.capabilities.add = ['SYS_ADMIN']; }],
  ['capabilities not dropped', p => { p.spec.containers[0].securityContext.capabilities = {}; }],
  ['a missing nodeSelector', p => { delete p.spec.nodeSelector; }],
  ['another node', p => { p.spec.nodeSelector['kubernetes.io/hostname'] = 'other'; }],
  ['a nodeName', p => { p.spec.nodeName = 'worker'; }],
  ['a floating tag', p => { p.spec.containers[0].image = 'registry.example/win11:latest'; }],
  ['another digest', p => { p.spec.containers[0].image = IMAGE.replace('c'.repeat(64), 'd'.repeat(64)); }],
  ['pull Always', p => { p.spec.containers[0].imagePullPolicy = 'Always'; }],
  ['a runtimeClassName', p => { p.spec.runtimeClassName = 'gvisor'; }],
  ['cluster DNS', p => { p.spec.dnsPolicy = 'ClusterFirst'; }],
  ['a service account token', p => { p.spec.automountServiceAccountToken = true; }],
  ['a port', p => { p.spec.containers[0].ports = [{ containerPort: 3389 }]; }],
  ['a bigger emptyDir', p => { p.spec.volumes[0].emptyDir.sizeLimit = '64Gi'; }],
  ['a memory emptyDir', p => { p.spec.volumes[0].emptyDir.medium = 'Memory'; }],
  ['root', p => { p.spec.securityContext.runAsUser = 0; }],
  ['another supplemental group', p => { p.spec.securityContext.supplementalGroups = [0]; }],
  ['container seccomp Unconfined', p => { p.spec.containers[0].securityContext.seccompProfile = { type: 'Unconfined' }; }],
  ['container seccomp RuntimeDefault', p => { p.spec.containers[0].securityContext.seccompProfile = { type: 'RuntimeDefault' }; }],
  ['another seccomp Localhost name', p => { p.spec.containers[0].securityContext.seccompProfile.localhostProfile = 'profiles/other.json'; }],
  ['container AppArmor Unconfined', p => { p.spec.containers[0].securityContext.appArmorProfile = { type: 'Unconfined' }; }],
  ['another AppArmor Localhost name', p => { p.spec.containers[0].securityContext.appArmorProfile.localhostProfile = 'unconfined-ish'; }],
  ['Pod seccomp Unconfined', p => { p.spec.securityContext.seccompProfile = { type: 'Unconfined' }; }],
  ['Pod seccomp Localhost', p => { p.spec.securityContext.seccompProfile = { type: 'Localhost', localhostProfile: 'profiles/orbit-win-passt.json' }; }],
  ['Pod AppArmor Unconfined', p => { p.spec.securityContext.appArmorProfile = { type: 'Unconfined' }; }],
  ['another AppArmor annotation', p => { p.metadata.annotations[APPARMOR_ANNOTATION] = 'unconfined'; }],
  ['an extra annotation', p => { p.metadata.annotations['orbit.dev/x'] = 'y'; }],
  ['an owner', p => { p.metadata.ownerReferences = [{ apiVersion: 'v1', kind: 'Pod', name: 'x', uid: 'u' }]; }],
  ['a finalizer', p => { p.metadata.finalizers = ['orbit.dev/keep']; }],
  ['a changed label', p => { p.metadata.labels['orbit.dev/windows-profile'] = 'win2025-dev'; }],
  ['an Android kind label', p => { p.metadata.labels['orbit.dev/sandbox-kind'] = 'android'; }],
  ['ephemeral containers', p => { p.spec.ephemeralContainers = [{ name: 'debug', image: 'busybox' }]; }],
];

test('the negative matrix: every difference from the Windows run or canary template is refused', () => {
  for (const [what, change] of NEGATIVE) {
    for (const [shape, base, row] of [['run', runPod, windowsRow('STARTING')], ['canary', canaryPod, null]] as const) {
      const pod = base();
      change(pod);
      const decision = review(pod, row);
      assert.equal(decision.allowed, false, `${shape}: ${what} was admitted`);
    }
  }
});

/** The profile objects with their keys in another order: reversed, or alphabetized as kubectl prints them. */
function reorderProfiles(pod: Pod, order: (keys: string[]) => string[]): Pod {
  const out = structuredClone(pod);
  const reorder = (o: Record<string, unknown>) => Object.fromEntries(order(Object.keys(o)).map(k => [k, o[k]]));
  const contexts = [out.spec.securityContext, ...(out.spec.containers as Array<Record<string, any>>).map(c => c.securityContext)] as Array<Record<string, any> | undefined>;
  for (const c of contexts) for (const key of ['seccompProfile', 'appArmorProfile']) if (c?.[key]) c[key] = reorder(c[key]);
  return out;
}

test('the valid run Pod and canary are admitted whatever the key order inside their security profiles', () => {
  const orders: Array<[string, (keys: string[]) => string[]]> = [['reversed', k => [...k].reverse()], ['alphabetized', k => [...k].sort()]];
  for (const [name, order] of orders) {
    for (const [shape, base, row] of [['run', runPod, windowsRow('STARTING')], ['canary', canaryPod, null]] as const) {
      const pod = reorderProfiles(base(), order);
      const profile = (pod.spec.containers as Array<Record<string, any>>)[0].securityContext.seccompProfile;
      assert.deepEqual(Object.keys(profile), order(['type', 'localhostProfile']), `${shape}: the keys were not reordered`);
      assert.equal(outcome(review(pod, row)), 'ADMITTED', `${shape} (${name} keys)`);
      assert.deepEqual(review(pod, row), { allowed: true, reason: 'AUTHORIZED' });
    }
  }
  // A reordered profile with another name is still refused.
  const bad = reorderProfiles(runPod(), k => [...k].reverse());
  (bad.spec.containers as Array<Record<string, any>>)[0].securityContext.seccompProfile.localhostProfile = 'profiles/other.json';
  assert.equal(review(bad, windowsRow('STARTING')).allowed, false);
});

test('kinds never cross: a Linux or Android row never authorizes a Windows Pod, nor a Windows row theirs', () => {
  const linux: SandboxAdmissionRow = { ...windowsRow('STARTING'), kind: 'LINUX', windowsProfile: null, imageRef: 'postgres:17', imageDigest: 'sha256:' + 'c'.repeat(64),
    pvcName: `sandbox-${ID}`, reservedCpu: 1000, reservedMemoryMiB: 4096, reservedEphemeralMiB: 1024, reservedDiskGiB: 10 };
  const phone = android.profiles['api36-phone'].image;
  const device: SandboxAdmissionRow = { ...windowsRow('STARTING'), kind: 'ANDROID', windowsProfile: null, androidProfile: 'api36-phone', imageRef: phone,
    imageDigest: phone.split('@')[1], reservedEphemeralMiB: 2048 };
  // A Windows Pod named for a Linux or an Android row, in the state their own run Pod is created in.
  for (const [what, row] of [['Linux', linux], ['Android', device], ['Linux with Windows fields', { ...linux, windowsProfile: 'win11-dev' }],
    ['Android with Windows fields', { ...device, windowsProfile: 'win11-dev' }], ['no kind', { ...windowsRow('STARTING'), kind: undefined }]] as Array<[string, SandboxAdmissionRow]>) {
    assert.equal(review(runPod(), row).allowed, false, `a ${what} row authorized a Windows Pod`);
  }
  // Their own Pods are still admitted for them.
  assert.equal(review(asAdmitted(buildAndroidSandboxRunPod(device, sandbox), false), device).allowed, true);
  // A Windows row authorizes neither a Linux nor an Android Pod, whatever their labels say.
  const androidPod = asAdmitted(buildAndroidSandboxRunPod(device, sandbox), false);
  const linuxPod = asAdmitted(buildSandboxRunPod({ ...linux }, sandbox), false);
  for (const [what, pod] of [['Android', androidPod], ['Linux', linuxPod]] as const) {
    assert.equal(review(pod, windowsRow('STARTING')).allowed, false, `a Windows row authorized a ${what} Pod`);
    const relabelled = structuredClone(pod);
    Object.assign(relabelled.metadata.labels!, { 'orbit.dev/sandbox-kind': 'windows', 'orbit.dev/windows-profile': 'win11-dev' });
    assert.equal(review(relabelled, windowsRow('STARTING')).allowed, false, `a relabelled ${what} Pod`);
  }
  // A Windows canary under an Android or Linux canary's name, or a Windows-labelled Linux canary, is not one.
  const asAndroidCanary = canaryPod();
  asAndroidCanary.metadata.name = `sandbox-android-canary-${CANARY}`;
  assert.equal(review(asAndroidCanary, null).allowed, false);
  const asLinuxCanary = canaryPod();
  asLinuxCanary.metadata.name = `sandbox-canary-${CANARY}`;
  assert.equal(review(asLinuxCanary, null).allowed, false);
});

test('the Windows-only fields never pass on Linux or Android Pods', () => {
  const linux: SandboxAdmissionRow = { kind: 'LINUX', id: ID, deploymentId: profile.environmentId, imageRef: 'postgres:17', imageDigest: 'sha256:' + 'c'.repeat(64),
    pvcName: `sandbox-${ID}`, reservedCpu: 1000, reservedMemoryMiB: 4096, reservedEphemeralMiB: 1024, reservedPods: 1, state: 'STARTING' };
  const phone = android.profiles['api36-phone'].image;
  const device: SandboxAdmissionRow = { ...linux, kind: 'ANDROID', androidProfile: 'api36-phone', imageRef: phone, imageDigest: phone.split('@')[1], pvcName: null,
    reservedCpu: 2000, reservedMemoryMiB: 8192, reservedEphemeralMiB: 2048, reservedDiskGiB: 0, reservedAttachments: 0 };
  const shapes = [['Linux', asAdmitted(buildSandboxRunPod(linux, sandbox), false), linux], ['Android', asAdmitted(buildAndroidSandboxRunPod(device, sandbox), false), device]] as const;
  for (const [kind, pod, row] of shapes) {
    assert.deepEqual(review(pod, row), { allowed: true, reason: 'AUTHORIZED' }, `${kind}: its own Pod`);
    for (const [what, change] of [
      ['the Windows seccomp profile', (s: any) => { s.containers[0].securityContext = { ...s.containers[0].securityContext, seccompProfile: { type: 'Localhost', localhostProfile: 'profiles/orbit-win-passt.json' } }; }],
      ['the Windows AppArmor profile', (s: any) => { s.containers[0].securityContext = { ...s.containers[0].securityContext, appArmorProfile: { type: 'Localhost', localhostProfile: 'orbit-win-passt' } }; }],
      ['seccomp Unconfined', (s: any) => { s.securityContext = { ...s.securityContext, seccompProfile: { type: 'Unconfined' } }; }],
      ['hostUsers: false', (s: any) => { s.hostUsers = false; }],
    ] as const) {
      const changed = structuredClone(pod);
      change(changed.spec);
      assert.equal(review(changed, row).allowed, false, `${kind}: ${what}`);
    }
    const annotated = structuredClone(pod);
    annotated.metadata.annotations = { [`container.apparmor.security.beta.kubernetes.io/${(pod.spec.containers as Array<{ name: string }>)[0].name}`]: 'localhost/orbit-win-passt' };
    assert.equal(review(annotated, row).allowed, false, `${kind}: an AppArmor annotation`);
  }
});

test('the Windows path rule is the relay\'s: drive-absolute, no UNC, .., stream or device name', () => {
  for (const ok of ['C:/work/out.txt', 'C:\\work\\out.txt', 'd:/', 'C:/work/icon.d/x', 'C:/work/COM10', 'C:/a/./b']) assert.ok(isWindowsSandboxPath(ok), ok);
  for (const bad of ['/work/out.txt', 'work/out.txt', 'C:work', '\\\\host\\share\\x', '\\\\?\\C:\\x', '\\\\.\\PhysicalDrive0', 'C:/work/../x', 'C:/a/b..\\..',
    'C:/work/out.txt:stream', 'C:/CON', 'C:/work/nul.txt', 'C:/work/con.d/x', 'C:/work/Com1', 'C:/work/LPT9.log', 'C:/work/aux. ', 'C:/work/COM¹', 'C:/a\0b', 'C:/' + 'a'.repeat(4094), '', '1:/x']) {
    assert.ok(!isWindowsSandboxPath(bad), JSON.stringify(bad));
  }
});

test('CONNECT: only container vm, no TTY, and the exact orbit-win-init ctl allowlist for the row\'s state', async () => {
  const row = { kind: 'WINDOWS', state: 'STARTING' as string, podName: sandboxRunPodName(ID) as string | null, stopReason: null as string | null };
  let pending: { id: string } | null = null;
  const execReads: unknown[] = [];
  const prisma = {
    managedSandbox: { findUnique: async () => row },
    managedSandboxExec: { findFirst: async (query: unknown) => { execReads.push(query); return pending; } },
    managedRunner: { findMany: async () => [] },
  };
  const controller = new ManagedRunnerAdmissionController(prisma as never, { available: true, profile } as unknown as ManagedRunnerRuntime, { enabled: true, problem: null });
  const logged: string[] = [];
  controller.log = { log: (line: string) => void logged.push(line), warn: (line: string) => void logged.push(line) } as never;
  const connect = async (command: string[], options: Record<string, unknown> = {}, request: Partial<PodAdmissionRequest> = {}) => {
    const response = (await controller.review({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', request: {
      ...captured('execInSandboxNamespace'), name: sandboxRunPodName(ID),
      object: { kind: 'PodExecOptions', container: 'vm', stdout: true, stderr: true, command, ...options } as unknown as Pod, ...request,
    } } as never)).response as { allowed: boolean; status?: { message: string } };
    return response.allowed ? 'ADMITTED' : response.status!.message.replace(/^orbit-cloud-runner-admission: /, '');
  };
  const ctl = (...args: string[]) => ['/.orbit/orbit-win-init', 'ctl', ...args];
  const REFUSED = 'WINDOWS_EXEC_REFUSED: The sandbox does not authorize this command.';
  const ID16 = '0123456789abcdef';
  const R = 'a'.repeat(32);

  // status at every active stage; nothing else before the machine is ready.
  for (const state of ['STARTING', 'SEEDING', 'RUNNING', 'STOPPING']) {
    row.state = state;
    assert.equal(await connect(ctl('status')), 'ADMITTED', state);
  }
  row.state = 'STARTING';
  for (const command of [ctl('run', '--frames'), ctl('screenshot'), ctl('kill', ID16), ctl('tar-out', 'C:/work')]) assert.equal(await connect(command, { stdin: command[2] === 'run' }), REFUSED, `${command.join(' ')} while STARTING`);

  row.state = 'RUNNING';
  for (const [command, stdin] of [
    [ctl('run', '--frames'), true],
    [ctl('attach', '--frames', ID16, '0'), true],
    [ctl('attach', '--frames', ID16, '9007199254740991'), true],
    [ctl('kill', ID16), false],
    [ctl('tar-in', 'C:/work'), true],
    [ctl('tar-in', 'C:\\work\\src'), true],
    [ctl('tar-out', 'C:/work/out.txt'), false],
    [ctl('screenshot'), false],
  ] as Array<[string[], boolean]>) {
    assert.equal(await connect(command, { stdin }), 'ADMITTED', command.join(' '));
  }
  row.state = 'SEEDING';
  assert.equal(await connect(ctl('run', '--frames'), { stdin: true }), 'ADMITTED');
  assert.equal(await connect(ctl('tar-in', 'C:/work'), { stdin: true }), 'ADMITTED');
  assert.equal(await connect(ctl('screenshot')), REFUSED, 'screenshot needs RUNNING');

  row.state = 'RUNNING';
  for (const [what, command, options] of [
    ['a TTY', ctl('status'), { tty: true }],
    ['another container', ctl('status'), { container: 'sandbox' }],
    ['no container', ctl('status'), { container: undefined }],
    ['no stdout', ctl('status'), { stdout: false }],
    ['no stderr', ctl('status'), { stderr: false }],
    ['a shell', ['/bin/sh'], {}],
    ['pwsh', ['pwsh', '-NoLogo'], {}],
    ['the Android supervisor', ['/.orbit/orbit-emu-init', 'ctl', 'status'], {}],
    ['the Linux supervisor', ['/.orbit/init', 'ctl', 'status'], {}],
    ['serve', ['/.orbit/orbit-win-init', 'serve'], {}],
    ['bake', ['/.orbit/orbit-win-init', 'bake'], {}],
    ['a command in the argv', ctl('run', '--frames', 'cmd', '/c', 'whoami'), { stdin: true }],
    ['run without --frames', ctl('run'), { stdin: true }],
    ['run without stdin', ctl('run', '--frames'), {}],
    ['status with stdin', ctl('status'), { stdin: true }],
    ['status with an argument', ctl('status', 'x'), {}],
    ['screenshot with an argument', ctl('screenshot', 'C:/x.png'), {}],
    ['attach without --frames', ctl('attach', ID16, '0'), { stdin: true }],
    ['attach with an uppercase ID', ctl('attach', '--frames', ID16.toUpperCase(), '0'), { stdin: true }],
    ['attach with a short ID', ctl('attach', '--frames', 'abc', '0'), { stdin: true }],
    ['attach with a negative offset', ctl('attach', '--frames', ID16, '-1'), { stdin: true }],
    ['attach with an unsafe offset', ctl('attach', '--frames', ID16, '9007199254740993'), { stdin: true }],
    ['attach with a hex offset', ctl('attach', '--frames', ID16, '0x10'), { stdin: true }],
    ['kill with stdin', ctl('kill', ID16), { stdin: true }],
    ['kill of a bad ID', ctl('kill', '../x'), {}],
    ['tar-in without stdin', ctl('tar-in', 'C:/work'), {}],
    ['tar-out with stdin', ctl('tar-out', 'C:/work'), { stdin: true }],
    ['tar-in to a Linux path', ctl('tar-in', '/work'), { stdin: true }],
    ['tar-in to a UNC path', ctl('tar-in', '\\\\host\\share'), { stdin: true }],
    ['tar-out of ..', ctl('tar-out', 'C:/work/../Windows'), {}],
    ['tar-out of a stream', ctl('tar-out', 'C:/work/a:b'), {}],
    ['tar-out of a device', ctl('tar-out', 'C:/work/CON'), {}],
    ['reset while RUNNING', ctl('reset', R), {}],
    ['an unknown verb', ctl('adb', 'open', R, '0'), { stdin: true }],
    ['a non-string arg', [...ctl('status'), 1 as unknown as string], {}],
  ] as Array<[string, string[], Record<string, unknown>]>) {
    assert.equal(await connect(command, options), REFUSED, what);
  }
  assert.ok(!logged.some(line => line.includes('whoami')), 'the user\'s command words are never logged');

  // reset R: STOPPING with a null stop reason and the pending reset-R exec row.
  row.state = 'STOPPING';
  assert.equal(await connect(ctl('reset', R)), REFUSED, 'no pending reset');
  pending = { id: 'exec' };
  assert.equal(await connect(ctl('reset', R)), 'ADMITTED');
  assert.deepEqual((execReads.at(-1) as { where: unknown }).where, { sandboxId: ID, state: 'RUNNING', commandId: `reset-${R}` });
  assert.equal(await connect(ctl('reset', R), { stdin: true }), REFUSED, 'reset with stdin');
  assert.equal(await connect(ctl('reset', R.toUpperCase())), REFUSED, 'an uppercase reset ID');
  assert.equal(await connect(ctl('reset', 'a'.repeat(31))), REFUSED, 'a short reset ID');
  assert.equal(await connect(ctl('run', '--frames'), { stdin: true }), REFUSED, 'no command during a reset');
  row.stopReason = 'OWNER';
  assert.equal(await connect(ctl('reset', R)), REFUSED, 'a stop wins over a late reset');
  row.stopReason = null;

  // Only the live run Pod the row names.
  row.state = 'RUNNING';
  row.podName = null;
  assert.equal(await connect(ctl('status')), REFUSED, 'a row with no live Pod');
  row.podName = sandboxRunPodName(ID);
  // attach, port-forward and exec into a Windows canary: the Windows guard's own refusal.
  assert.equal(await connect(ctl('status'), {}, { subResource: 'attach' }), REFUSED, 'attach');
  assert.equal(await connect([], {}, { subResource: 'portforward' }), REFUSED, 'portforward');
  assert.equal(await connect(ctl('status'), {}, { name: windowsCanaryPodName(CANARY) }), REFUSED, 'exec into the canary');
  // The same CONNECTs on a Linux machine keep the Linux guard's codes.
  row.kind = 'LINUX';
  assert.match(await connect(ctl('status'), {}, { subResource: 'attach' }), /^UNEXPECTED_OPERATION: /);
  assert.equal(await connect(['/.orbit/init', 'ctl', 'status'], { container: 'sandbox' }), 'ADMITTED');
  // An Android machine's argv never passes for Windows, and a Windows argv never for Android.
  row.kind = 'ANDROID';
  assert.equal(await connect(ctl('status')), 'ANDROID_EXEC_REFUSED: The device does not authorize this command.');
});

test('a macOS row runs on a Mac: it authorizes no Pod of any shape, and no exec into one', async () => {
  const row = windowsRow('STARTING', { kind: 'MACOS', windowsProfile: null });
  for (const object of [runPod(), asAdmitted(buildWindowsSandboxRunPod(windowsRow('QUEUED', { queuedFrom: 'STARTING' }), sandbox))]) {
    assert.equal(outcome(review(object, row)), 'NOT_EXPECTED_NOW: A macOS sandbox runs on a Mac and has no Pod.');
  }
  const prisma = {
    managedSandbox: { findUnique: async () => ({ kind: 'MACOS', state: 'RUNNING', podName: sandboxRunPodName(ID), stopReason: null }) },
    managedRunner: { findMany: async () => [] },
  };
  const controller = new ManagedRunnerAdmissionController(prisma as never, { available: true, profile } as unknown as ManagedRunnerRuntime, { enabled: true, problem: null });
  controller.log = { log: () => undefined, warn: () => undefined } as never;
  const response = (await controller.review({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', request: {
    ...captured('execInSandboxNamespace'), name: sandboxRunPodName(ID),
    object: { kind: 'PodExecOptions', container: 'vm', stdout: true, stderr: true, command: ['/.orbit/orbit-win-init', 'ctl', 'status'] } as unknown as Pod,
  } } as never)).response as { allowed: boolean; status?: { message: string } };
  assert.equal(response.allowed, false);
  assert.match(response.status!.message, /A macOS sandbox runs on a Mac and has no Pod\./);
});
