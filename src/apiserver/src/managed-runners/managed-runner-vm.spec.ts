import assert from 'node:assert/strict';
import { test } from 'node:test';

import { TEST_MANAGER_USERNAME, TEST_VM_CONFIG, testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { decidePodAdmission, type PodAdmissionMapping } from './managed-runner-admission';
import { computeShare } from './managed-runner-capacity';
import { parseManagedRunnerProfile, selectsVm, type ManagedRunnerProfile } from './managed-runner-profile';
import { buildManagedPod, buildManagedRunnerPod, buildManagedSecret, managedPvcName, managedSecretName, managedVmSecretName, podIdentityProblem } from './managed-runner-resources';
import type { Pod } from './kube-client';

const profile = testManagedRunnerProfile({ files: true });
const vmProfile: ManagedRunnerProfile = {
  ...profile,
  runner: { ...profile.runner, vm: TEST_VM_CONFIG },
  capacity: { ...profile.capacity, compute: { ...profile.capacity.compute, kvmSlots: 1 } },
};
const runnerId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const identity = { runnerId, ownerId: '0199a1b2-0000-7000-8000-000000000001', generation: 3, namespace: profile.kubernetes.namespace };
const pvcUid = 'pvc-uid';
const mapping: PodAdmissionMapping = {
  ...identity, pvcName: managedPvcName(runnerId), pvcUid, podUid: null, vmShape: true,
  managementState: 'STARTING', resourceOperationKind: 'CREATE_POD', resourceOperationState: 'PENDING',
  volumeInitializedAt: null,
};
const vmPod = (initialized = false) => buildManagedRunnerPod(identity, pvcUid, vmProfile, {
  vmShape: true, volumeInitializedAt: initialized ? new Date() : null,
});
const decide = (pod: Pod, row = mapping, username = TEST_MANAGER_USERNAME) => decidePodAdmission({
  uid: 'review', operation: 'CREATE', namespace: identity.namespace, userInfo: { username }, object: pod,
}, new Map([[row.pvcName, row]]), { namespace: identity.namespace, managerUsername: TEST_MANAGER_USERNAME, image: profile.runner.image, profile: vmProfile });

test('VM profile requires both opt-ins, a digest, a node selector and a KVM budget', () => {
  assert.equal(selectsVm(profile, { vmShape: true }), false);
  assert.equal(selectsVm(vmProfile, { vmShape: false }), false);
  assert.equal(selectsVm(vmProfile, { vmShape: true }), true);
  assert.deepEqual(parseManagedRunnerProfile(vmProfile), { ok: true, profile: vmProfile });
  for (const vm of [{ ...TEST_VM_CONFIG, image: 'latest' }, { ...TEST_VM_CONFIG, nodeSelector: {} },
    { ...TEST_VM_CONFIG, kvmGid: 0 }, { ...TEST_VM_CONFIG, podMemoryExtra: '0' }]) {
    assert.equal(parseManagedRunnerProfile({ ...vmProfile, runner: { ...profile.runner, vm } }).ok, false);
  }
  assert.equal(parseManagedRunnerProfile({ ...vmProfile, capacity: profile.capacity }).ok, false);
});

test('switch off or one unselected runner produces the existing runc Pod unchanged, including Drive', () => {
  const old = buildManagedPod(identity, pvcUid, profile, { omitVolumeInit: true });
  for (const [p, selected] of [[profile, true], [vmProfile, false], [{ ...vmProfile, runner: { ...profile.runner, vm: { enabled: false } } }, true]] as const) {
    assert.deepEqual(buildManagedRunnerPod(identity, pvcUid, p, { vmShape: selected, omitVolumeInit: true }), old);
  }
  assert.deepEqual(computeShare(vmProfile), computeShare(profile));
});

test('VM Pod has the native network sidecar, only the four volumes, the KVM slot and the priced memory limit', () => {
  const pod = vmPod();
  const spec = pod.spec as any;
  assert.equal(spec.initContainers[0].restartPolicy, 'Always');
  assert.equal(spec.initContainers[0].name, 'net');
  assert.deepEqual(spec.initContainers[0].securityContext.seccompProfile, { type: 'Localhost', localhostProfile: 'profiles/orbit-win-passt.json' });
  assert.deepEqual(spec.securityContext.supplementalGroups, [105]);
  assert.equal(spec.containers[0].name, 'vmm');
  assert.equal(spec.runtimeClassName, undefined);
  assert.deepEqual(spec.volumes.map((v: any) => v.name), ['bootstrap', 'vm', 'scratch', 'blk']);
  assert.deepEqual(spec.volumes[3].csi, { driver: 'blk.orbit.dev', readOnly: true,
    volumeAttributes: { runner: runnerId, claim: mapping.pvcName, generation: '3', pvcUid } });
  assert.equal(spec.containers[0].resources.requests[TEST_VM_CONFIG.kvmResourceName], '1');
  assert.equal(spec.containers[0].resources.limits[TEST_VM_CONFIG.kvmResourceName], '1');
  assert.equal(spec.containers[0].resources.limits.memory, '5504Mi');
  assert.equal(spec.initContainers[0].resources.limits.memory, '128Mi');
  assert.equal(computeShare(vmProfile, true).memoryBytes, 5.5 * 2 ** 30);
  assert.equal(computeShare(vmProfile, true).kvmSlots, 1);
  assert.equal(computeShare(vmProfile, true).ephemeralBytes, 8 * 2 ** 30);
  const format = (p: Pod) => (p.spec.containers as any[])[0].env.find((e: { name: string; value: string }) => e.name === 'ORBIT_FORMAT').value;
  assert.equal(format(pod), '1');
  assert.equal(format(vmPod(true)), '0');
  assert.equal(podIdentityProblem(pod, identity, pvcUid), null);
  const boot = buildManagedSecret(identity, 'runner', 'drive');
  assert.equal(Buffer.from(boot.data!['drive-token'], 'base64').toString(), 'drive');
  assert.equal(buildManagedSecret(identity, 'runner').data!['drive-token'], undefined);
});

test("a VM generation's Secret is its own by name, and its Pod reads that one; the runc shape keeps its one name", () => {
  assert.equal(managedVmSecretName(runnerId, 3), `mr-boot-${runnerId}-3`);
  assert.equal(buildManagedSecret(identity, 'runner', 'drive').metadata.name, `mr-boot-${runnerId}-3`);
  assert.equal((vmPod().spec.volumes![0].secret as { secretName: string }).secretName, `mr-boot-${runnerId}-3`);
  assert.equal(buildManagedSecret(identity, 'runner').metadata.name, `mr-boot-${runnerId}`);
  const runc = buildManagedRunnerPod(identity, pvcUid, vmProfile, { vmShape: false });
  assert.equal((runc.spec.volumes!.find((v) => v.name === 'bootstrap')!.secret as { secretName: string }).secretName, `mr-boot-${runnerId}`);
});

test("the profile's host aliases are on the VM Pod too, and admission holds the Pod to them", () => {
  const hostAliases = [{ ip: '10.66.0.4', hostnames: ['orbit.invalid'] }];
  const aliased = { ...vmProfile, runner: { ...vmProfile.runner, hostAliases } };
  const policy = { namespace: identity.namespace, managerUsername: TEST_MANAGER_USERNAME, image: profile.runner.image, profile: aliased };
  const pod = buildManagedRunnerPod(identity, pvcUid, aliased, { vmShape: true, volumeInitializedAt: null });
  assert.deepEqual(pod.spec, { ...vmPod().spec, hostAliases });
  const judge = (object: Pod) => decidePodAdmission({
    uid: 'review', operation: 'CREATE', namespace: identity.namespace, userInfo: { username: TEST_MANAGER_USERNAME }, object,
  }, new Map([[mapping.pvcName, mapping]]), policy);
  assert.equal(judge(pod).allowed, true);
  const elsewhere = structuredClone(pod);
  (elsewhere.spec.hostAliases as typeof hostAliases)[0].ip = '10.66.0.5';
  assert.equal(judge(elsewhere).allowed, false);
  assert.equal(judge(vmPod()).allowed, false);
});

test('admission accepts the VM shape and rejects each variation', () => {
  assert.equal(decide(vmPod()).allowed, true);
  const defaulted = vmPod();
  const spec = defaulted.spec as any;
  Object.assign(spec, { schedulerName: 'default-scheduler', serviceAccountName: 'default', serviceAccount: 'default',
    priority: 0, preemptionPolicy: 'PreemptLowerPriority' });
  spec.tolerations = [...spec.tolerations, ...['not-ready', 'unreachable'].map(node => ({
    key: 'node.kubernetes.io/' + node, operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300,
  }))];
  for (const container of [...spec.initContainers, ...spec.containers]) {
    container.terminationMessagePath = '/dev/termination-log';
    container.terminationMessagePolicy = 'File';
  }
  defaulted.metadata.annotations!['container.apparmor.security.beta.kubernetes.io/net'] = 'localhost/orbit-win-passt';
  assert.equal(decide(defaulted).allowed, true);
  assert.equal(decide(vmPod(true), { ...mapping, volumeInitializedAt: new Date() }).allowed, true);
  assert.equal(decide(vmPod(), { ...mapping, vmShape: false }).allowed, false);
  assert.equal(decide(vmPod(), mapping, 'other').allowed, false);
  assert.equal(decide(buildManagedPod(identity, pvcUid, vmProfile)).allowed, false);
  assert.equal(decide(vmPod(true)).allowed, false);
  const mutations: Record<string, (p: any) => void> = {
    pvc: p => p.spec.volumes.push({ name: 'data', persistentVolumeClaim: { claimName: mapping.pvcName } }),
    unrelatedPvc: p => p.spec.volumes.push({ name: 'data', persistentVolumeClaim: { claimName: 'other' } }),
    drive: p => p.spec.volumes.push({ name: 'drive', csi: { driver: 'drive.orbit.dev' } }),
    legacyDrive: p => p.spec.volumes.push({ name: 'drive', csi: { driver: 'files.orbit.dev' } }),
    hostPath: p => p.spec.volumes.push({ name: 'host', hostPath: { path: '/' } }),
    secret: p => p.spec.volumes[0].secret.secretName = 'other',
    earlierSecret: p => p.spec.volumes[0].secret.secretName = managedVmSecretName(runnerId, 2),
    laterSecret: p => p.spec.volumes[0].secret.secretName = managedVmSecretName(runnerId, 4),
    runcSecret: p => p.spec.volumes[0].secret.secretName = managedSecretName(runnerId),
    attrs: p => p.spec.volumes[3].csi.volumeAttributes.extra = 'x',
    runner: p => p.spec.volumes[3].csi.volumeAttributes.runner = 'invalid',
    claim: p => p.spec.volumes[3].csi.volumeAttributes.claim = 'other',
    generation: p => p.spec.volumes[3].csi.volumeAttributes.generation = '2',
    uid: p => p.spec.volumes[3].csi.volumeAttributes.pvcUid = 'other',
    writable: p => p.spec.volumes[3].csi.readOnly = false,
    privileged: p => p.spec.containers[0].securityContext.privileged = true,
    capability: p => p.spec.containers[0].securityContext.capabilities.add = ['SYS_ADMIN'],
    seccomp: p => p.spec.securityContext.seccompProfile.type = 'Unconfined',
    apparmor: p => delete p.spec.initContainers[0].securityContext.appArmorProfile,
    user: p => p.spec.securityContext.runAsUser = 0,
    token: p => p.spec.automountServiceAccountToken = true,
    links: p => p.spec.enableServiceLinks = true,
    node: p => p.spec.nodeSelector = {},
    nodeName: p => p.spec.nodeName = 'other',
    runtime: p => p.spec.runtimeClassName = 'gvisor',
    slot: p => delete p.spec.containers[0].resources.requests[TEST_VM_CONFIG.kvmResourceName],
    memory: p => p.spec.containers[0].resources.limits.memory = '4Gi',
    ephemeral: p => p.spec.ephemeralContainers = [{ name: 'debug', image: TEST_VM_CONFIG.image }],
    image: p => p.spec.containers[0].image = profile.runner.image,
    stopOrder: p => delete p.spec.initContainers[0].restartPolicy,
    finalizer: p => p.metadata.finalizers = [],
    hostNetwork: p => p.spec.hostNetwork = true,
    hostPID: p => p.spec.hostPID = true,
    hostIPC: p => p.spec.hostIPC = true,
  };
  const before = vmPod();
  const resized = structuredClone(before);
  (resized.spec.containers as any[])[0].resources.limits.memory = '4Gi';
  const update = decidePodAdmission({
    uid: 'review', operation: 'UPDATE', subResource: 'resize', namespace: identity.namespace,
    oldObject: before, object: resized,
  }, new Map([[mapping.pvcName, mapping]]), { namespace: identity.namespace, managerUsername: TEST_MANAGER_USERNAME, image: profile.runner.image, profile: vmProfile });
  assert.equal(update.allowed, false);
  for (const [name, mutate] of Object.entries(mutations)) {
    const pod = vmPod();
    mutate(pod);
    assert.equal(decide(pod).allowed, false, name);
  }
});
