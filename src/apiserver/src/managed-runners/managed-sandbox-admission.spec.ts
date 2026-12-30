import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
/**
 * The sandbox namespace's admission (docs/sandbox-design.md §4.1, §4.3; managed-runner-admission.ts,
 * `decideSandboxPodAdmission` and `decidePodExecAdmission`) and its cluster objects (deploy/managed-runner/sandbox,
 * deploy/managed-runner/admission). Every Pod here starts from an AdmissionReview k3s v1.36.5 really sent for the
 * shapes managed-sandbox-pods.ts builds (managed-sandbox-admission.fixture.json: the API server's defaults and its
 * canonical quantities included), then differs from it in one way at a time.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedSandboxState } from '@prisma/client';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { Pod } from './kube-client';
import {
  decidePodExecAdmission,
  decideSandboxPodAdmission,
  type PodAdmissionDecision,
  type PodAdmissionRequest,
  type SandboxAdmissionPolicy,
  type SandboxAdmissionRow,
} from './managed-runner-admission';
import { ManagedRunnerAdmissionController } from './managed-runner-admission.controller';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import {
  SANDBOX_UNPACK_COMMAND,
  buildAndroidSandboxRunPod, buildAndroidCanaryPod,
  buildSandboxCanaryPod,
  buildSandboxRunPod,
  buildSandboxUnpackPod,
  canonicalCpu,
  canonicalMiB,
  sandboxImagePullRef,
  sandboxPodDifference,
  sandboxPodOfName,
  sandboxRunPodName,
} from './managed-sandbox-pods';

const REPO = path.resolve(__dirname, '../../../..');
const json = (relative: string) => JSON.parse(readFileSync(path.join(REPO, relative), 'utf8'));
const FIXTURE = json('src/apiserver/src/managed-runners/managed-sandbox-admission.fixture.json') as {
  reviews: Record<string, { request: PodAdmissionRequest }>;
};
const captured = (key: string): PodAdmissionRequest => structuredClone(FIXTURE.reviews[key].request);

const defaultProfile = testManagedRunnerProfile({ sandbox: true });
const profile = structuredClone(defaultProfile);
// The captured k3s AdmissionReview fixture was recorded with requests.cpu = 1 and requests.memory = 4Gi (factors = 1).
profile.sandbox!.sizes = { ...profile.sandbox!.sizes, cpuRequestFactor: 1, memoryRequestFactor: 1 };
const sandbox = profile.sandbox!;
const NS = sandbox.context.namespace;
const MANAGER = sandbox.context.username;
const ID = '0190a3b2-0000-7000-8000-000000000001';
const CANARY = '0190a3b2-0000-7000-8000-0000000000ca';
const DIGEST = `sha256:${'c'.repeat(64)}`;
const policy: SandboxAdmissionPolicy = { sandbox, deploymentId: profile.environmentId, enabled: true };

function row(state: ManagedSandboxState, over: Partial<SandboxAdmissionRow> = {}): SandboxAdmissionRow {
  return {
    kind: 'LINUX',
    id: ID,
    deploymentId: profile.environmentId,
    imageRef: 'postgres:17',
    imageDigest: DIGEST,
    pvcName: `sandbox-${ID}`,
    reservedCpu: 1000,
    reservedMemoryMiB: 4096,
    reservedEphemeralMiB: 1024,
    reservedPods: 1,
    state,
    ...over,
  };
}

/** The create the API server sent for `key`, with its Pod changed by `change`. */
function changed(key: 'unpack' | 'run' | 'canary', change: (pod: Pod & { spec: Record<string, any> }) => void): PodAdmissionRequest {
  const request = captured(key);
  change(request.object as Pod & { spec: Record<string, any> });
  return request;
}

const STATE_OF = { unpack: 'UNPACKING', run: 'STARTING', canary: 'RUNNING' } as const;
function decide(request: PodAdmissionRequest, kind: 'unpack' | 'run' | 'canary' = 'run'): PodAdmissionDecision {
  return decideSandboxPodAdmission(request, kind === 'canary' ? null : row(STATE_OF[kind]), policy);
}
function refusal(decision: PodAdmissionDecision): string {
  return decision.allowed ? 'ADMITTED' : `${decision.code}: ${decision.message}`;
}

test('the builder is what the API server shows admission: the captured Pods have no difference from it', () => {
  const r = row('UNPACKING');
  const built = { unpack: buildSandboxUnpackPod(r, sandbox), run: buildSandboxRunPod(r, sandbox), canary: buildSandboxCanaryPod(CANARY, profile.environmentId, sandbox) };
  for (const key of ['unpack', 'run', 'canary'] as const) {
    assert.equal(sandboxPodDifference(captured(key).object!, built[key]), null, key);
  }
  assert.equal(canonicalCpu(1000), '1');
  assert.equal(canonicalCpu(1500), '1500m');
  assert.equal(canonicalMiB(4096), '4Gi');
  assert.equal(canonicalMiB(1536), '1536Mi');
  assert.equal(sandboxImagePullRef('postgres:17', DIGEST), `postgres@${DIGEST}`);
  assert.equal(sandboxImagePullRef('registry.example:5000/team/img:1.2', DIGEST), `registry.example:5000/team/img@${DIGEST}`);
  assert.equal(sandboxImagePullRef(`ghcr.io/o/i@sha256:${'d'.repeat(64)}`, DIGEST), `ghcr.io/o/i@${DIGEST}`);
  assert.deepEqual(sandboxPodOfName(sandboxRunPodName(ID)), { kind: 'run', id: ID });
  assert.deepEqual(sandboxPodOfName(`sandbox-${ID}-unpack`), { kind: 'unpack', id: ID });
  assert.deepEqual(sandboxPodOfName(`sandbox-canary-${CANARY}`), { kind: 'canary', id: CANARY });
  for (const name of [`sandbox-${ID}`, `sandbox-canary-${ID}-run`, `sandbox-${ID}-shell`, `sandbox-${ID.toUpperCase()}-run`, 'sandbox-x-run', undefined]) {
    assert.equal(sandboxPodOfName(name), null, String(name));
  }
});

test('each shape is admitted from the manager while its row expects it, dry runs included', () => {
  assert.deepEqual(decide(captured('unpackDryRun'), 'unpack'), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decide(captured('unpack'), 'unpack'), { allowed: true, reason: 'AUTHORIZED' });
  for (const state of ['STARTING', 'WAKING'] as const) {
    assert.deepEqual(decideSandboxPodAdmission(captured('run'), row(state), policy), { allowed: true, reason: 'AUTHORIZED' }, state);
  }
  assert.deepEqual(decide(captured('canary'), 'canary'), { allowed: true, reason: 'AUTHORIZED' });
  // With the default request factors (0.5), a 1-core / 4 GiB sandbox expects requests.cpu = 500m and requests.memory = 2Gi.
  const defaultPolicy: SandboxAdmissionPolicy = { sandbox: defaultProfile.sandbox!, deploymentId: defaultProfile.environmentId, enabled: true };
  const overcommitted = changed('run', (pod) => {
    pod.spec.containers[0].resources.requests.cpu = '500m';
    pod.spec.containers[0].resources.requests.memory = '2Gi';
  });
  assert.deepEqual(decideSandboxPodAdmission(overcommitted, row('STARTING'), defaultPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.match(refusal(decideSandboxPodAdmission(captured('run'), row('STARTING'), defaultPolicy)), /requests\.cpu differs/);
  const cpuOnly = changed('run', (pod) => { pod.spec.containers[0].resources.requests.cpu = '500m'; });
  assert.match(refusal(decideSandboxPodAdmission(cpuOnly, row('STARTING'), defaultPolicy)), /requests\.memory differs/);
  // The unpack Pod's pinned command: the image's own entrypoint never runs, only Orbit's copier.
  assert.deepEqual((captured('unpack').object!.spec.containers as any)[0].command, [...SANDBOX_UNPACK_COMMAND]);
  assert.deepEqual(SANDBOX_UNPACK_COMMAND, ['/orbit-bin/init', 'unpack', '--to', '/target/rootfs']);
});

test('only the manager, only under a name a row of this deployment expects, only in the state that creates it', () => {
  const cases: Array<[string, PodAdmissionRequest, SandboxAdmissionRow | null, string, SandboxAdmissionPolicy?]> = [
    ['an operator (captured: system:admin)', captured('runByAdmin'), row('STARTING'), 'NOT_THE_MANAGER'],
    ['the runner manager', { ...captured('run'), userInfo: { username: profile.admission.managerUsername } }, row('STARTING'), 'NOT_THE_MANAGER'],
    ['the switch off', captured('run'), row('STARTING'), 'SANDBOXES_OFF', { ...policy, enabled: false }],
    ['a name no sandbox Pod has', changed('run', (p) => (p.metadata.name = 'debug-shell')), row('STARTING'), 'NOT_A_SANDBOX_POD_NAME'],
    ['no row', captured('run'), null, 'NO_SUCH_SANDBOX'],
    ['another sandbox\'s row', captured('run'), row('STARTING', { id: CANARY }), 'NO_SUCH_SANDBOX'],
    ['a row of another deployment', captured('run'), row('STARTING', { deploymentId: 'other-deployment' }), 'NOT_THIS_DEPLOYMENT'],
    ['a row whose volume is not the sandbox\'s', captured('run'), row('STARTING', { pvcName: 'mr-data-x' }), 'NOT_THE_VOLUME'],
    ['a row holding no compute', captured('run'), row('STARTING', { reservedPods: 0 }), 'NOT_RESERVED'],
    ['a run Pod while unpacking', captured('run'), row('UNPACKING'), 'NOT_EXPECTED_NOW'],
    ['a second run Pod while running', captured('run'), row('RUNNING'), 'NOT_EXPECTED_NOW'],
    ['a run Pod of a stopped sandbox', captured('run'), row('STOPPED'), 'NOT_EXPECTED_NOW'],
    ['a run Pod of a purged sandbox', captured('run'), row('PURGED'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod after the unpack', captured('unpack'), row('STARTING'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod on a wake', captured('unpack'), row('WAKING'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod with no digest resolved', captured('unpack'), row('UNPACKING', { imageDigest: null }), 'NO_DIGEST'],
    ['the run shape for another size', captured('run'), row('STARTING', { reservedMemoryMiB: 8192 }), 'NOT_THE_SANDBOX_SHAPE'],
    ['the unpack shape of another digest', captured('unpack'), row('UNPACKING', { imageDigest: `sha256:${'e'.repeat(64)}` }), 'NOT_THE_SANDBOX_SHAPE'],
  ];
  for (const [what, request, r, code, p] of cases) {
    const decision = decideSandboxPodAdmission(request, r, p ?? policy);
    assert.equal(decision.allowed, false, what);
    assert.equal(!decision.allowed && decision.code, code, `${what}: ${refusal(decision)}`);
  }
});

test('a queued row expects the Pod of the state it left, and no other (§16.3)', () => {
  // A queue pass asks for the Pod under the row's name while the row still says QUEUED, and moves the row after.
  const queued = (from: ManagedSandboxState | null, over: Partial<SandboxAdmissionRow> = {}) => row('QUEUED', { queuedFrom: from, ...over });
  assert.deepEqual(decideSandboxPodAdmission(captured('unpack'), queued('UNPACKING'), policy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideSandboxPodAdmission(captured('unpackDryRun'), queued('UNPACKING'), policy), { allowed: true, reason: 'AUTHORIZED' });
  for (const from of ['STARTING', 'WAKING'] as const) {
    assert.deepEqual(decideSandboxPodAdmission(captured('run'), queued(from), policy), { allowed: true, reason: 'AUTHORIZED' }, from);
  }
  const cases: Array<[string, PodAdmissionRequest, SandboxAdmissionRow, string]> = [
    ['a run Pod of a row queued from UNPACKING', captured('run'), queued('UNPACKING'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod of a row queued from STARTING', captured('unpack'), queued('STARTING'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod of a queued wake', captured('unpack'), queued('WAKING'), 'NOT_EXPECTED_NOW'],
    ['a run Pod of a row queued at the call, before any Pod', captured('run'), queued('RESOLVING'), 'NOT_EXPECTED_NOW'],
    ['an unpack Pod of a row queued for its volume', captured('unpack'), queued('PROVISIONING'), 'NOT_EXPECTED_NOW'],
    ['a run Pod of a queued row that names no state', captured('run'), queued(null), 'NOT_EXPECTED_NOW'],
    // Queued changes when a Pod is expected and nothing else: every other rule holds as for the state it left.
    ['a queued row holding no compute', captured('run'), queued('STARTING', { reservedPods: 0 }), 'NOT_RESERVED'],
    ['a queued row of another deployment', captured('run'), queued('STARTING', { deploymentId: 'other-deployment' }), 'NOT_THIS_DEPLOYMENT'],
    ['a queued row with no digest resolved', captured('unpack'), queued('UNPACKING', { imageDigest: null }), 'NO_DIGEST'],
    ['a queued row of another size', captured('run'), queued('WAKING', { reservedMemoryMiB: 8192 }), 'NOT_THE_SANDBOX_SHAPE'],
    ['the manager\'s name on another user', { ...captured('run'), userInfo: { username: profile.admission.managerUsername } }, queued('STARTING'), 'NOT_THE_MANAGER'],
  ];
  for (const [what, request, r, code] of cases) {
    const decision = decideSandboxPodAdmission(request, r, policy);
    assert.equal(decision.allowed, false, what);
    assert.equal(!decision.allowed && decision.code, code, `${what}: ${refusal(decision)}`);
  }
  const refused = decideSandboxPodAdmission(captured('run'), queued('UNPACKING'), policy);
  assert.match(refusal(refused), /is QUEUED \(queued from UNPACKING\): its run Pod is created only while STARTING or WAKING/);
});

/** Every §4.1 and §12.9 difference, on the run Pod and on the unpack Pod, each refused with the rule it broke. */
test('a Pod differing from either shape in any listed way is refused', () => {
  type Case = [string, 'unpack' | 'run' | 'canary', (p: any) => void, RegExp];
  const run = (p: any) => p.spec.containers[0];
  const unpack = (p: any) => p.spec.containers[0];
  const cases: Case[] = [
    // another image
    ['run: another base image', 'run', (p) => (run(p).image = `registry.invalid/orbit-sandbox-base@sha256:${'f'.repeat(64)}`), /another image/],
    ['run: the requested image instead of the base', 'run', (p) => (run(p).image = `postgres@${DIGEST}`), /another image/],
    ['unpack: the image by its tag', 'unpack', (p) => (unpack(p).image = 'postgres:17'), /another image/],
    ['unpack: another init image', 'unpack', (p) => (p.spec.initContainers[0].image = 'busybox:1'), /another image/],
    ['run: a second container', 'run', (p) => p.spec.containers.push({ ...run(p), name: 'side' }), /another image/],
    ['unpack: no init container', 'unpack', (p) => delete p.spec.initContainers, /another image/],
    // another claim
    ['run: another claim', 'run', (p) => (p.spec.volumes[0].persistentVolumeClaim.claimName = `sandbox-${CANARY}`), /exactly the sandbox's claim/],
    ['run: a runner\'s claim beside its own', 'run', (p) => p.spec.volumes.push({ name: 'x', persistentVolumeClaim: { claimName: 'mr-data-11111111-1111-4111-8111-111111111111' } }), /exactly the sandbox's claim/],
    ['unpack: another claim', 'unpack', (p) => (p.spec.volumes[0].persistentVolumeClaim.claimName = 'other'), /exactly the sandbox's claim/],
    ['run: a generic ephemeral volume', 'run', (p) => p.spec.volumes.push({ name: 'e', ephemeral: { volumeClaimTemplate: { spec: {} } } }), /exactly the sandbox's claim/],
    ['run: the claim read-only', 'run', (p) => (p.spec.volumes[0].persistentVolumeClaim.readOnly = true), /persistentVolumeClaim\.readOnly/],
    // an added capability
    ['run: NET_ADMIN beside SYS_ADMIN', 'run', (p) => run(p).securityContext.capabilities.add.push('NET_ADMIN'), /adds a capability/],
    ['run: SYS_PTRACE instead of SYS_ADMIN', 'run', (p) => (run(p).securityContext.capabilities.add = ['SYS_PTRACE']), /adds a capability/],
    ['unpack: SYS_ADMIN', 'unpack', (p) => (unpack(p).securityContext.capabilities = { add: ['SYS_ADMIN'] }), /adds a capability/],
    ['unpack init: CHOWN added', 'unpack', (p) => (p.spec.initContainers[0].securityContext.capabilities = { add: ['CHOWN'] }), /adds a capability/],
    ['canary: NET_RAW', 'canary', (p) => (p.spec.containers[0].securityContext.capabilities.add = ['NET_RAW']), /adds a capability/],
    // host path, host namespaces, privileged
    ['run: a host path', 'run', (p) => p.spec.volumes.push({ name: 'h', hostPath: { path: '/' } }), /host path/],
    ['unpack: a host path', 'unpack', (p) => p.spec.volumes.push({ name: 'h', hostPath: { path: '/var/lib/rancher' } }), /host path/],
    ['run: host network', 'run', (p) => (p.spec.hostNetwork = true), /host namespace/],
    ['run: host PID', 'run', (p) => (p.spec.hostPID = true), /host namespace/],
    ['unpack: host IPC', 'unpack', (p) => (p.spec.hostIPC = true), /host namespace/],
    ['run: host users', 'run', (p) => (p.spec.hostUsers = true), /host namespace/],
    ['run: privileged', 'run', (p) => (run(p).securityContext.privileged = true), /privileged/],
    ['unpack init: privileged', 'unpack', (p) => (p.spec.initContainers[0].securityContext.privileged = true), /privileged/],
    // ephemeral containers
    ['run: an ephemeral container', 'run', (p) => (p.spec.ephemeralContainers = [{ name: 'd', image: 'busybox' }]), /ephemeral containers/],
    // no runtime class
    ['run: no runtime class', 'run', (p) => delete p.spec.runtimeClassName, /RuntimeClass gvisor/],
    ['unpack: runc', 'unpack', (p) => (p.spec.runtimeClassName = 'runc'), /RuntimeClass gvisor/],
    ['canary: no runtime class', 'canary', (p) => delete p.spec.runtimeClassName, /RuntimeClass gvisor/],
    // cluster DNS
    ['run: cluster DNS', 'run', (p) => (p.spec.dnsPolicy = 'ClusterFirst'), /cluster's DNS/],
    ['unpack: cluster DNS', 'unpack', (p) => (p.spec.dnsPolicy = 'Default'), /cluster's DNS/],
    ['run: the cluster DNS service as a resolver', 'run', (p) => (p.spec.dnsConfig.nameservers = ['10.43.0.10']), /dnsConfig\.nameservers/],
    ['run: a search domain', 'run', (p) => (p.spec.dnsConfig.searches = ['svc.cluster.local']), /dnsConfig\.searches/],
    // a service-account token, service links
    ['run: a token', 'run', (p) => (p.spec.automountServiceAccountToken = true), /service account token/],
    ['unpack: the token left to the default', 'unpack', (p) => delete p.spec.automountServiceAccountToken, /service account token/],
    ['run: a projected token volume', 'run', (p) => p.spec.volumes.push({ name: 't', projected: { sources: [{ serviceAccountToken: { path: 't' } }] } }), /spec\.volumes/],
    ['run: another service account', 'run', (p) => (p.spec.serviceAccountName = 'orbit-sandbox-manager'), /serviceAccountName/],
    ['run: service links', 'run', (p) => (p.spec.enableServiceLinks = true), /service links/],
    // the run Pod's read-only root
    ['run: a writable root', 'run', (p) => (run(p).securityContext.readOnlyRootFilesystem = false), /readOnlyRootFilesystem/],
    ['run: no statement of the root', 'run', (p) => delete run(p).securityContext.readOnlyRootFilesystem, /readOnlyRootFilesystem/],
    // the unpack Pod's pinned command
    ['unpack: a shell instead of the copier', 'unpack', (p) => (unpack(p).command = ['/bin/sh', '-c', 'curl x | sh']), /command/],
    ['unpack: the image\'s own entrypoint', 'unpack', (p) => delete unpack(p).command, /command/],
    ['unpack: arguments after the copier', 'unpack', (p) => (unpack(p).args = ['--also', '/etc']), /args/],
    ['unpack: the copier to another target', 'unpack', (p) => (unpack(p).command[3] = '/target'), /command/],
    ['unpack init: another command', 'unpack', (p) => (p.spec.initContainers[0].command = ['/bin/sh']), /command/],
    ['run: another command', 'run', (p) => (run(p).command = ['/.orbit/init', 'serve', '--no-egress-proof']), /command/],
    // everything else of the shape
    ['run: no probe targets', 'run', (p) => (run(p).env = []), /env/],
    ['run: an extra variable', 'run', (p) => run(p).env.push({ name: 'GODEBUG', value: 'x' }), /env/],
    ['run: no limits', 'run', (p) => delete run(p).resources.limits, /resources/],
    ['run: more memory than reserved', 'run', (p) => (run(p).resources.limits.memory = '8Gi'), /resources/],
    ['unpack init: no requests', 'unpack', (p) => delete p.spec.initContainers[0].resources.requests, /resources/],
    ['run: the volume somewhere else', 'run', (p) => (run(p).volumeMounts[0].mountPath = '/'), /volumeMounts/],
    ['run: a subPath', 'run', (p) => (run(p).volumeMounts[0].subPath = 'rootfs'), /volumeMounts/],
    ['unpack: a writable copier mount', 'unpack', (p) => delete unpack(p).volumeMounts[1].readOnly, /volumeMounts/],
    ['unpack: a bigger emptyDir', 'unpack', (p) => (p.spec.volumes[1].emptyDir.sizeLimit = '10Gi'), /emptyDir/],
    ['unpack: a memory emptyDir', 'unpack', (p) => (p.spec.volumes[1].emptyDir.medium = 'Memory'), /emptyDir/],
    ['run: another user', 'run', (p) => (run(p).securityContext.runAsUser = 1000), /runAsUser/],
    ['run: a seccomp or AppArmor change', 'run', (p) => (run(p).securityContext.seccompProfile = { type: 'Unconfined' }), /seccompProfile/],
    ['run: pod-level sysctls', 'run', (p) => (p.spec.securityContext = { sysctls: [{ name: 'net.ipv4.ip_forward', value: '1' }] }), /securityContext/],
    ['run: a fixed node', 'run', (p) => (p.spec.nodeName = 'node-a'), /nodeName/],
    ['run: tolerating every taint', 'run', (p) => p.spec.tolerations.push({ operator: 'Exists' }), /tolerations/],
    ['run: a priority class', 'run', (p) => (p.spec.priorityClassName = 'system-node-critical'), /priorityClassName/],
    ['run: restarting', 'run', (p) => (p.spec.restartPolicy = 'Always'), /restartPolicy/],
    ['run: a shared process namespace', 'run', (p) => (p.spec.shareProcessNamespace = true), /shareProcessNamespace/],
    ['run: a longer grace', 'run', (p) => (p.spec.terminationGracePeriodSeconds = 3600), /terminationGracePeriodSeconds/],
    ['canary: no deadline', 'canary', (p) => delete p.spec.activeDeadlineSeconds, /activeDeadlineSeconds/],
    ['canary: a volume', 'canary', (p) => (p.spec.volumes = [{ name: 'e', emptyDir: {} }]), /spec\.volumes/],
    ['run: a gVisor annotation', 'run', (p) => (p.metadata.annotations = { 'dev.gvisor.flag.network': 'host' }), /annotations/],
    ['run: a finalizer', 'run', (p) => (p.metadata.finalizers = ['x/y']), /finalizers/],
    ['run: an owner', 'run', (p) => (p.metadata.ownerReferences = [{ apiVersion: 'v1', kind: 'Pod', name: 'x', uid: 'u' }]), /owner/],
    ['run: another sandbox\'s label', 'run', (p) => (p.metadata.labels['orbit.dev/sandbox'] = CANARY), /metadata\.labels/],
    ['run: an extra label', 'run', (p) => (p.metadata.labels.extra = '1'), /metadata\.labels/],
    ['run: another deployment\'s label', 'run', (p) => (p.metadata.labels['orbit.dev/deployment'] = 'other'), /metadata\.labels/],
  ];
  for (const [what, kind, change, reason] of cases) {
    const decision = decide(changed(kind, change), kind);
    assert.equal(decision.allowed, false, what);
    assert.equal(!decision.allowed && decision.code, 'NOT_THE_SANDBOX_SHAPE', `${what}: ${refusal(decision)}`);
    assert.match(refusal(decision), reason, what);
  }
});

test('an update may not change a sandbox Pod; ephemeral containers and resizes are refused', () => {
  // Captured: an operator's `kubectl label` and `kubectl debug` on a Pod in the namespace.
  const label = captured('labelUpdate');
  assert.deepEqual(decideSandboxPodAdmission(label, null, policy), { allowed: false, code: 'IMMUTABLE_SHAPE', message: "an update may not change a sandbox Pod's labels" });
  const same = { ...label, object: structuredClone(label.oldObject) };
  assert.deepEqual(decideSandboxPodAdmission(same, null, policy), { allowed: true, reason: 'UNCHANGED' });
  const spec = { ...same, object: structuredClone(label.oldObject) } as PodAdmissionRequest;
  (spec.object!.spec as any).activeDeadlineSeconds = 5;
  assert.equal(refusal(decideSandboxPodAdmission(spec, null, policy)), "IMMUTABLE_SHAPE: an update may not change a sandbox Pod's spec");
  const debug = captured('ephemeralContainer');
  assert.equal(debug.subResource, 'ephemeralcontainers');
  assert.match(refusal(decideSandboxPodAdmission(debug, null, policy)), /^EPHEMERAL_CONTAINER: /);
  assert.match(refusal(decideSandboxPodAdmission({ ...same, subResource: 'resize' }, null, policy)), /^RESIZE: /);
  assert.match(refusal(decideSandboxPodAdmission({ ...captured('run'), operation: 'DELETE' }, row('STARTING'), policy)), /^UNEXPECTED_OPERATION: /);
  assert.match(refusal(decideSandboxPodAdmission({ ...captured('run'), namespace: 'orbit-cloud' }, row('STARTING'), policy)), /^NOT_THE_SANDBOX_NAMESPACE: /);
});

test('pods/exec: the manager only into a sandbox\'s run Pod; never in another namespace, never attach or port-forward', () => {
  // Captured: the manager's WebSocket exec (CONNECT, PodExecOptions) into a Pod of the sandbox namespace.
  const exec = captured('execInSandboxNamespace');
  assert.equal(exec.operation, 'CONNECT');
  assert.equal(exec.userInfo?.username, MANAGER);
  assert.match(refusal(decidePodExecAdmission(exec, sandbox)), /^NOT_A_RUN_POD: /);
  const intoRun = { ...exec, name: sandboxRunPodName(ID) };
  assert.deepEqual(decidePodExecAdmission(intoRun, sandbox), { allowed: true, reason: 'AUTHORIZED' });
  for (const [what, request, code] of [
    ['a runner Pod', { ...intoRun, namespace: profile.kubernetes.namespace, name: 'mr-11111111-1111-4111-8111-111111111111' }, 'EXEC_OUTSIDE_SANDBOXES'],
    ['kube-system', { ...intoRun, namespace: 'kube-system', name: 'coredns-x' }, 'EXEC_OUTSIDE_SANDBOXES'],
    ['the unpack Pod', { ...intoRun, name: `sandbox-${ID}-unpack` }, 'NOT_A_RUN_POD'],
    ['the canary', { ...intoRun, name: `sandbox-canary-${CANARY}` }, 'NOT_A_RUN_POD'],
    ['attach', { ...intoRun, subResource: 'attach' }, 'UNEXPECTED_OPERATION'],
    ['port-forward', { ...intoRun, subResource: 'portforward' }, 'UNEXPECTED_OPERATION'],
  ] as Array<[string, PodAdmissionRequest, string]>) {
    const decision = decidePodExecAdmission(request, sandbox);
    assert.equal(!decision.allowed && decision.code, code, `${what}: ${refusal(decision)}`);
  }
  // matchConditions keep everyone else's exec away from Orbit; one that arrives anyway is not this guard's.
  assert.deepEqual(decidePodExecAdmission({ ...intoRun, namespace: 'orbit-cloud', userInfo: { username: 'system:admin' } }, sandbox), { allowed: true, reason: 'NOT_MANAGED' });
  assert.match(refusal(decidePodExecAdmission(intoRun, undefined)), /^NO_SANDBOXES: /);
});

test('the controller sends each request to its decision, reads the row by the Pod\'s name, and fails closed', async () => {
  const reads: unknown[] = [];
  let found: SandboxAdmissionRow | null = row('STARTING');
  const prisma = {
    managedSandbox: { findUnique: async (query: unknown) => { reads.push(query); return found; } },
    managedRunner: { findMany: async () => [] },
  };
  const runtime = { available: true, profile } as unknown as ManagedRunnerRuntime;
  const review = (request: PodAdmissionRequest) => ({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', request }) as never;
  const controller = new ManagedRunnerAdmissionController(prisma as never, runtime, { enabled: true, problem: null });
  controller.log = { log: () => {}, warn: () => {} } as never;

  assert.deepEqual((await controller.review(review(captured('run')))).response, { uid: captured('run').uid, allowed: true });
  assert.deepEqual((reads[0] as { where: unknown }).where, { id: ID }, 'the row is read by the id the name carries');
  found = row('RUNNING');
  const refused = (await controller.review(review(captured('run')))).response as { allowed: boolean; status: { message: string } };
  assert.equal(refused.allowed, false);
  assert.match(refused.status.message, /^orbit-cloud-runner-admission: NOT_EXPECTED_NOW: /);
  reads.length = 0;
  assert.equal((await controller.review(review(captured('canary')))).response.allowed, true);
  assert.equal(reads.length, 0, 'the canary has no row');
  assert.equal((await controller.review(review({ ...captured('execInSandboxNamespace'), name: sandboxRunPodName(ID) }))).response.allowed, true);
  const device = Object.assign(row('STARTING', { kind: 'ANDROID' }), { podName: sandboxRunPodName(ID) });
  found = device;
  const execDevice = async (command: string[], options: object = {}) => {
    const request = { ...captured('execInSandboxNamespace'), name: device.podName, object: {
      container: 'emulator', stdout: true, stderr: true, command, ...options,
    } as unknown as Pod };
    return (await controller.review(review(request))).response.allowed;
  };
  const ctl = ['/.orbit/orbit-emu-init', 'ctl'];
  assert.equal(await execDevice([...ctl, 'status']), true);
  assert.equal(await execDevice([...ctl, 'status'], { tty: true }), false);
  assert.equal(await execDevice([...ctl, 'status'], { container: 'sandbox' }), false);
  assert.equal(await execDevice([...ctl, 'screenshot']), false);
  device.state = 'RUNNING';
  assert.equal(await execDevice([...ctl, 'screenshot']), true);
  assert.equal(await execDevice(['/bin/sh']), false);
  assert.equal(await execDevice([...ctl, 'screenshot', 'extra']), false);
  assert.equal(await execDevice([...ctl, 'adb', 'open', 'a'.repeat(32), '0'], { stdin: true }), true);
  assert.equal(await execDevice([...ctl, 'adb', 'resume', 'a'.repeat(32), '-1'], { stdin: true }), false);
  const outside = await controller.review(review({ ...captured('execInSandboxNamespace'), namespace: profile.kubernetes.namespace }));
  assert.equal(outside.response.allowed, false);

  const off = new ManagedRunnerAdmissionController(prisma as never, runtime, { enabled: false, problem: null });
  off.log = controller.log;
  found = row('STARTING');
  assert.match(((await off.review(review(captured('run')))).response as any).status.message, /SANDBOXES_OFF/);
  const failing = new ManagedRunnerAdmissionController(
    { managedSandbox: { findUnique: async () => { throw new Error('database down'); } } } as never, runtime, { enabled: true, problem: null },
  );
  await assert.rejects(failing.review(review(captured('run'))), /database down/);
  const noSandboxes = new ManagedRunnerAdmissionController(prisma as never, { available: true, profile: testManagedRunnerProfile() } as never);
  noSandboxes.log = controller.log;
  const exec = (await noSandboxes.review(review({ ...captured('execInSandboxNamespace'), name: sandboxRunPodName(ID) }))).response as any;
  assert.match(exec.status.message, /NO_SANDBOXES/);
  const pod = (await noSandboxes.review(review(captured('run')))).response as any;
  assert.equal(pod.allowed, false, 'a sandbox Pod on a deployment without sandboxes is refused, not left to the runner guard');
  assert.match(pod.status.message, /NO_SANDBOXES/);
});

// ---- the cluster objects ------------------------------------------------------------------------------------

const SANDBOX_DIR = 'deploy/managed-runner/sandbox';

test('the webhook configurations: the sandbox namespace\'s Pods, and only the manager\'s exec, failing closed', () => {
  const pods = json('deploy/managed-runner/admission/sandbox-pod-admission-webhook.template.json');
  assert.equal(pods.webhooks.length, 1);
  const [p] = pods.webhooks;
  assert.equal(p.failurePolicy, 'Fail');
  assert.equal(p.sideEffects, 'None');
  assert.deepEqual(p.namespaceSelector, { matchLabels: { 'kubernetes.io/metadata.name': NS } });
  assert.equal(p.objectSelector, undefined, 'never selected by labels');
  assert.equal(p.matchConditions, undefined, 'every request in the namespace, whoever sends it');
  assert.deepEqual(p.rules, [{ apiGroups: [''], apiVersions: ['v1'], operations: ['CREATE', 'UPDATE'], resources: ['pods', 'pods/ephemeralcontainers', 'pods/resize'], scope: 'Namespaced' }]);
  assert.equal(p.clientConfig.url, 'https://__ORBIT_HOST__/api/managed-runner/admission');

  const exec = json('deploy/managed-runner/admission/sandbox-exec-admission-webhook.template.json');
  assert.equal(exec.webhooks.length, 1);
  const [e] = exec.webhooks;
  assert.equal(e.failurePolicy, 'Fail');
  assert.equal(e.namespaceSelector, undefined, 'every namespace: the manager is refused outside its own');
  assert.deepEqual(e.rules, [{ apiGroups: [''], apiVersions: ['v1'], operations: ['CONNECT'], resources: ['pods/exec', 'pods/attach', 'pods/portforward'], scope: 'Namespaced' }]);
  assert.deepEqual(e.matchConditions, [{ name: 'sandbox-manager-only', expression: "request.userInfo.username == '__SANDBOX_MANAGER_USERNAME__'" }],
    "only the manager's own requests: an operator's exec never reaches Orbit");
  assert.equal(e.clientConfig.url, p.clientConfig.url);
});

test('the manager\'s Role: Pods, claims and pods/exec get and create, in the sandbox namespace only; reads only beyond it', () => {
  const items = json(`${SANDBOX_DIR}/manager-rbac.json`).items as any[];
  const of = (kind: string) => items.filter((i) => i.kind === kind);
  assert.deepEqual(items.map((i) => i.kind).sort(), ['ClusterRole', 'ClusterRoleBinding', 'Role', 'RoleBinding', 'ServiceAccount']);
  const [sa] = of('ServiceAccount');
  assert.equal(`system:serviceaccount:${sa.metadata.namespace}:${sa.metadata.name}`, MANAGER, 'the test profile names this identity');
  const [role] = of('Role');
  assert.equal(role.metadata.namespace, NS);
  assert.deepEqual(role.rules, [
    { apiGroups: [''], resources: ['pods'], verbs: ['get', 'list', 'watch', 'create', 'delete'] },
    { apiGroups: [''], resources: ['persistentvolumeclaims'], verbs: ['get', 'list', 'create', 'patch', 'delete'] },
    { apiGroups: [''], resources: ['pods/exec'], verbs: ['get', 'create'] },
    // §16.12 (S34): a stuck Pod's failure quotes its latest event; list only, no watch, get or create.
    { apiGroups: [''], resources: ['events'], verbs: ['list'] },
  ]);
  const [cluster] = of('ClusterRole');
  for (const rule of cluster.rules) {
    assert.ok(rule.verbs.every((v: string) => ['get', 'list'].includes(v)), `cluster-wide only reads: ${JSON.stringify(rule)}`);
    assert.ok(!rule.resources.some((r: string) => r.startsWith('pods') || r === 'secrets'), `no Pod, exec or Secret beyond the namespace: ${JSON.stringify(rule)}`);
  }
  for (const binding of [...of('RoleBinding'), ...of('ClusterRoleBinding')]) {
    assert.deepEqual(binding.subjects, [{ kind: 'ServiceAccount', name: sa.metadata.name, namespace: NS }]);
  }
});

test('the NetworkPolicy: no ingress, public IPv4 only, every private, shared, link-local, loopback and reserved range refused', () => {
  const policy = json(`${SANDBOX_DIR}/network-policy.template.json`);
  assert.equal(policy.metadata.namespace, NS);
  assert.deepEqual(policy.spec.podSelector, {}, 'every Pod of the namespace');
  assert.deepEqual(policy.spec.policyTypes, ['Ingress', 'Egress']);
  assert.deepEqual(policy.spec.ingress, []);
  assert.equal(policy.spec.egress.length, 1);
  const [rule] = policy.spec.egress;
  assert.equal(rule.ports, undefined);
  assert.equal(rule.to.length, 1, 'one peer: no namespace or Pod selector, no IPv6 block');
  assert.equal(rule.to[0].ipBlock.cidr, '0.0.0.0/0');
  const except: string[] = rule.to[0].ipBlock.except;
  for (const range of [
    '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
    '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
  ]) assert.ok(except.includes(range), `${range} is refused`);
  assert.equal(except.at(-1), '__SANDBOX_BLOCKED_CIDRS__', 'the operator adds sandboxBlockedCidrs');
  // Ceph (10.66.0.2, 192.168.1.12), the node's private address, the API and DNS Services all fall in the refused ranges.
  const inRange = (ip: string, cidr: string) => {
    const n = (a: string) => a.split('.').reduce((v, o) => v * 256 + Number(o), 0);
    const [base, bits] = cidr.split('/');
    const size = 2 ** (32 - Number(bits));
    return Math.floor(n(ip) / size) === Math.floor(n(base) / size);
  };
  for (const ip of ['10.66.0.2', '192.168.1.12', '10.66.0.3', '10.43.0.1', '10.43.0.10', '10.42.0.5', '169.254.169.254', '127.0.0.1']) {
    assert.ok(except.some((c) => c.includes('/') && inRange(ip, c)), `${ip} is refused`);
  }
});

test('the quota, the StorageClass and the RuntimeClass are the ones the profile and the Pods name', () => {
  const quota = json(`${SANDBOX_DIR}/resource-quota.template.json`);
  assert.equal(quota.metadata.namespace, NS);
  assert.equal(quota.metadata.name, 'sandbox-budget');
  for (const key of ['requests.cpu', 'requests.memory', 'limits.memory', 'requests.ephemeral-storage', 'requests.storage']) {
    assert.ok(quota.spec.hard[key], `the quota bounds ${key}`);
  }
  assert.equal(quota.spec.hard['pods'], undefined, 'storage alone bounds them');
  assert.equal(quota.spec.hard['persistentvolumeclaims'], undefined, 'storage alone bounds them');
  // The sandboxes' totals live in this object alone (§5): the operator sets each value, no profile field templates it,
  // and the manager may neither read nor write it.
  for (const [key, value] of Object.entries(quota.spec.hard as Record<string, string>)) {
    assert.match(value, /^__QUOTA_[A-Z_]+__$/, `${key} is the operator's to set`);
  }
  assert.match(quota.metadata.annotations['orbit.dev/totals'], /The cluster operator sets every value here directly; Orbit neither writes nor reads this object.*On \.3, requests\.memory and limits\.memory are 32Gi \(owner, 2026-12-04\), and requests\.ephemeral-storage and limits\.ephemeral-storage are 40Gi \(owner, 2026-12-13, for Windows sandboxes\)\./);
  const rbac = json(`${SANDBOX_DIR}/manager-rbac.json`).items as any[];
  const rules = rbac.flatMap((item) => (item.rules ?? []) as Array<{ resources: string[] }>);
  assert.ok(rules.length > 0);
  assert.ok(!rules.some((r) => r.resources.some((name) => /quota/i.test(name))), 'no RBAC on resourcequotas: Orbit does not read the quota');
  // A sandbox Pod's CPU limit is twice its request (Burstable, managed-sandbox-pods.ts): a CPU limit bound equal to the
  // budget would refuse Pods before their requests filled it.
  assert.equal(quota.spec.hard['limits.cpu'], undefined, 'the quota bounds CPU requests, not CPU limits');
  const sc = json(`${SANDBOX_DIR}/storageclass.template.json`);
  const runners = json('deploy/managed-runner/storage/storageclass.template.json');
  assert.equal(sc.metadata.name, sandbox.storageClass);
  assert.equal(sc.reclaimPolicy, 'Delete', 'a purge deletes the RBD image with the claim');
  assert.equal(sc.parameters.reflink, undefined, 'no reflink');
  assert.equal(sc.parameters['csi.storage.k8s.io/fstype'], 'xfs');
  assert.equal(sc.parameters.mounter, 'rbd-nbd');
  assert.deepEqual(sc.mountOptions, ['noatime', 'discard']);
  assert.deepEqual(Object.keys(sc.parameters).sort(), Object.keys(runners.parameters).sort(), 'the runners\' parameters, the same secrets and pool');
  assert.equal(sc.provisioner, runners.provisioner);
  const rc = json(`${SANDBOX_DIR}/runtimeclass.json`);
  assert.equal(rc.metadata.name, sandbox.runtimeClass);
  assert.equal(rc.handler, 'runsc');
  assert.equal(rc.overhead, undefined, 'the API server would add it to every Pod, and the shape would refuse them');
  assert.equal(rc.scheduling, undefined);
  assert.equal(json(`${SANDBOX_DIR}/namespace.json`).metadata.name, NS);
});

test('Android run and canary admission binds the KVM Pod to its approved profile and reservation', () => {
  const android = testAndroidProfile();
  const sandboxProfile = { ...sandbox, android };
  const profile = 'api36-tablet';
  const imageRef = android.profiles[profile].image;
  const device = row('STARTING', { kind: 'ANDROID', androidProfile: profile, imageRef, imageDigest: imageRef.split('@')[1],
    pvcName: null, reservedAttachments: 0, reservedDiskGiB: 0, reservedCpu: 2000, reservedMemoryMiB: 8192, reservedEphemeralMiB: 2048 });
  const defaults = captured('run').object!.spec;
  for (const [owner, pod] of [[device, buildAndroidSandboxRunPod(device, sandboxProfile)],
    [null, buildAndroidCanaryPod(CANARY, device.deploymentId, sandboxProfile, android, profile)]] as const) {
    for (const key of ['schedulerName', 'serviceAccountName', 'serviceAccount', 'priority', 'preemptionPolicy', 'tolerations']) pod.spec[key] = defaults[key];
    const container = (pod.spec.containers as Record<string, unknown>[])[0];
    Object.assign(container, { terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File' });
    const review = (object: Pod) => decideSandboxPodAdmission({ ...captured('run'), object }, owner, { ...policy, sandbox: sandboxProfile });
    assert.deepEqual(review(pod), { allowed: true, reason: 'AUTHORIZED' });
    for (const mutate of [
      (s: any) => { s.containers[0].image += '1'; },
      (s: any) => { s.containers[0].securityContext.privileged = true; },
      (s: any) => { s.containers[0].securityContext.capabilities.add = ['SYS_ADMIN']; },
      (s: any) => { s.volumes.push({ name: 'host', hostPath: { path: '/' } }); },
      (s: any) => { delete s.containers[0].resources.requests[android.kvmResourceName]; },
      (s: any) => { s.runtimeClassName = 'gvisor'; },
      (s: any) => { s.dnsPolicy = 'ClusterFirst'; },
      (s: any) => { s.containers[0].command = ['/bin/sh']; },
    ]) {
      const changed = structuredClone(pod);
      mutate(changed.spec);
      assert.equal(review(changed).allowed, false);
    }
  }
});
