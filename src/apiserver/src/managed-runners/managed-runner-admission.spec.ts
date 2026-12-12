/**
 * The single-Pod admission guard, offline (docs/managed-runner-design.md, "Single Pod and single
 * writer protection"; managed-runner-admission.ts). The decision is a pure function of the review,
 * the mapping the database holds for each claim and the profile, so every case here is decided
 * exactly as the webhook decides it. The webhook's own refusals — switched off, unavailable, no
 * token, a malformed review, a database that fails — are its HTTP answers, which the API server,
 * with the template's `failurePolicy: Fail`, turns into a refused Pod.
 *
 * The same decision runs against a real database and a fake API server (with its one-object-per-name
 * rule and concurrent creates) in managed-runner-fencing.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ExecutionContext } from '@nestjs/common';
import { GUARDS_METADATA, PATH_METADATA } from '@nestjs/common/constants';

import { sha256 } from '../common/crypto.util';
import { FAKE_ADMISSION_WEBHOOK_NAME } from '../test-support/fake-kube-client';
import {
  TEST_ADMISSION_WEBHOOK_TOKEN,
  TEST_MANAGER_USERNAME,
  testManagedRunnerProfile,
} from '../test-support/managed-runner-profile.fixture';
import type { Pod } from './kube-client';
import {
  MANAGED_ADMISSION_DENIAL_MARKER,
  admissionReviewResponse,
  decidePodAdmission,
  podImages,
  type PodAdmissionDecision,
  type PodAdmissionMapping,
  type PodAdmissionRequest,
} from './managed-runner-admission';
import { ManagedRunnerAdmissionController, ManagedRunnerAdmissionGuard, reviewPodAdmission } from './managed-runner-admission.controller';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { buildManagedPod, managedPodName, managedPvcName, managedSecretName } from './managed-runner-resources';

const OWNER = '11111111-1111-4111-8111-111111111111';
const RUNNER = '22222222-2222-4222-8222-222222222222';
const OTHER_RUNNER = '33333333-3333-4333-8333-333333333333';
const PVC_UID = '44444444-4444-4444-8444-444444444444';
const profile = testManagedRunnerProfile();
const NS = profile.kubernetes.namespace;
const policy = { namespace: NS, managerUsername: TEST_MANAGER_USERNAME, image: profile.runner.image };
const DEPLOY = path.resolve(__dirname, '../../../../deploy/managed-runner');

/** A mapping that has reserved generation 3: STARTING, no Pod recorded, the create pending. */
function reserved(overrides: Partial<PodAdmissionMapping> = {}): PodAdmissionMapping {
  return {
    ownerId: OWNER,
    runnerId: RUNNER,
    generation: 3,
    pvcName: managedPvcName(RUNNER),
    pvcUid: PVC_UID,
    podUid: null,
    managementState: 'STARTING',
    resourceOperationKind: 'CREATE_POD',
    resourceOperationState: 'PENDING',
    ...overrides,
  };
}

/** The Pod the manager creates for generation 3. */
function authorizedPod(generation = 3): Pod {
  return buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation, namespace: NS }, PVC_UID, profile);
}

/** Any Pod that mounts the runner's data volume, as a tenant, an operator or a controller might write it. */
function podUsingTheVolume(name: string, options: { nodeName?: string; labels?: Record<string, string>; readOnly?: boolean } = {}): Pod {
  return {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name, namespace: NS, ...(options.labels ? { labels: options.labels } : {}) },
    spec: {
      ...(options.nodeName ? { nodeName: options.nodeName } : {}),
      containers: [{ name: 'shell', image: 'busybox', volumeMounts: [{ name: 'data', mountPath: '/data' }] }],
      volumes: [{ name: 'data', persistentVolumeClaim: { claimName: managedPvcName(RUNNER), ...(options.readOnly ? { readOnly: true } : {}) } }],
    },
  };
}

function create(object: Pod, username = TEST_MANAGER_USERNAME, extra: Partial<PodAdmissionRequest> = {}): PodAdmissionRequest {
  return {
    uid: 'review-uid',
    resource: { group: '', version: 'v1', resource: 'pods' },
    operation: 'CREATE',
    namespace: NS,
    name: object.metadata.name,
    userInfo: { username },
    object,
    oldObject: null,
    ...extra,
  };
}

function decide(request: PodAdmissionRequest, mapping: PodAdmissionMapping | null = reserved()): PodAdmissionDecision {
  return decidePodAdmission(request, new Map([[managedPvcName(RUNNER), mapping]]), policy);
}

function refusedWith(decision: PodAdmissionDecision, code: string, label: string): void {
  assert.equal(decision.allowed, false, `${label}: admitted`);
  assert.equal((decision as { code: string }).code, code, `${label}: ${JSON.stringify(decision)}`);
}

test('the authorized Pod is admitted: the manager, the fixed name, the reserved generation, the template', () => {
  assert.deepEqual(decide(create(authorizedPod())), { allowed: true, reason: 'AUTHORIZED' });
  // Labels play no part in it either way.
  const unlabelled = authorizedPod();
  delete unlabelled.metadata.labels;
  assert.deepEqual(decide(create(unlabelled)), { allowed: true, reason: 'AUTHORIZED' });
});

test('the template with /tmp on the data volume is admitted, and a running Pod of the earlier emptyDir template still updates', () => {
  const pod = authorizedPod();
  assert.ok((pod.spec.containers as Array<{ volumeMounts: Array<{ subPath?: string }> }>)[0].volumeMounts.some((m) => m.subPath === '.orbit-tmp'));
  assert.deepEqual(decide(create(pod)), { allowed: true, reason: 'AUTHORIZED' });
  // A Pod made before the change keeps its emptyDir /tmp until it stops; the next generation is the new template.
  const earlier = structuredClone(pod);
  earlier.metadata.uid = 'pod-uid';
  earlier.spec.volumes = [...earlier.spec.volumes!, { name: 'temporary', emptyDir: { sizeLimit: '1Gi' } }];
  for (const c of [...(earlier.spec.initContainers as Array<{ volumeMounts: Array<{ name: string; mountPath: string }> }>),
    ...(earlier.spec.containers as Array<{ volumeMounts: Array<{ name: string; mountPath: string }> }>)]) {
    c.volumeMounts = c.volumeMounts.map((m) => (m.mountPath === '/tmp' ? { name: 'temporary', mountPath: '/tmp' } : m));
  }
  const relabelled = structuredClone(earlier);
  relabelled.metadata.labels = { ...relabelled.metadata.labels, extra: 'x' };
  const recorded = reserved({ podUid: 'pod-uid', managementState: 'READY', resourceOperationState: 'COMPLETED' });
  assert.deepEqual(
    decide({ ...create(relabelled, 'system:serviceaccount:kube-system:generic-garbage-collector'), operation: 'UPDATE', oldObject: earlier }, recorded),
    { allowed: true, reason: 'UNCHANGED' },
  );
  // A volume of its own mounted at /tmp, a hostPath, is still no managed runner's.
  const hostTmp = structuredClone(pod);
  hostTmp.spec.volumes = [...hostTmp.spec.volumes!, { name: 'host-tmp', hostPath: { path: '/tmp' } }];
  refusedWith(decide(create(hostTmp)), 'NOT_THE_TEMPLATE', 'a hostPath /tmp');
});

test('a Pod with the profile\'s host aliases is admitted, and an update that leaves them alone is unchanged', () => {
  const aliased = { ...profile, runner: { ...profile.runner, hostAliases: [{ ip: '10.66.0.4', hostnames: ['orbit.invalid'] }] } };
  const pod = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, aliased);
  assert.ok(pod.spec.hostAliases);
  assert.deepEqual(decide(create(pod)), { allowed: true, reason: 'AUTHORIZED' });
  const before = { ...pod, metadata: { ...pod.metadata, uid: 'pod-uid' } };
  const relabelled = structuredClone(before);
  relabelled.metadata.labels = { ...relabelled.metadata.labels, extra: 'x' };
  const recorded = reserved({ podUid: 'pod-uid', managementState: 'READY', resourceOperationState: 'COMPLETED' });
  assert.deepEqual(
    decide({ ...create(relabelled, 'system:serviceaccount:kube-system:generic-garbage-collector'), operation: 'UPDATE', oldObject: before }, recorded),
    { allowed: true, reason: 'UNCHANGED' },
  );
});

test("the runner-id label a mount's peer policy selects by is the mapping's runner, and on its Pod alone", () => {
  const pod = authorizedPod();
  assert.equal(pod.metadata.labels?.['orbit.dev/runner-id'], RUNNER);
  const mislabelled = authorizedPod();
  mislabelled.metadata.labels = { ...mislabelled.metadata.labels, 'orbit.dev/runner-id': OTHER_RUNNER };
  refusedWith(decide(create(mislabelled)), 'NOT_THE_OWNER', "another runner's label");
  // An update may not move it to another runner, nor take it off.
  const before = { ...pod, metadata: { ...pod.metadata, uid: 'pod-uid' } };
  const recorded = reserved({ podUid: 'pod-uid', managementState: 'READY', resourceOperationState: 'COMPLETED' });
  const update = (after: Pod): PodAdmissionRequest => ({
    ...create(after, 'system:serviceaccount:kube-system:generic-garbage-collector'),
    operation: 'UPDATE',
    oldObject: before,
  });
  const moved = structuredClone(before);
  moved.metadata.labels!['orbit.dev/runner-id'] = OTHER_RUNNER;
  refusedWith(decide(update(moved), recorded), 'IMMUTABLE_IDENTITY', 'the label moved to another runner');
  const stripped = structuredClone(before);
  delete stripped.metadata.labels!['orbit.dev/runner-id'];
  refusedWith(decide(update(stripped), recorded), 'IMMUTABLE_IDENTITY', 'the label taken off');
  // No other Pod of the namespace carries it: not on create, by anyone, and not set by an update.
  const tenant = 'system:serviceaccount:orbit-cloud-test:default';
  const plain: Pod = { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'impostor', namespace: NS }, spec: { containers: [{ name: 'shell', image: 'busybox' }] } };
  const impostor: Pod = { ...plain, metadata: { ...plain.metadata, labels: { 'orbit.dev/runner-id': RUNNER } } };
  refusedWith(decide(create(impostor, tenant)), 'RUNNER_LABEL_NOT_MANAGED', 'a Pod of no runner with the label');
  refusedWith(decide(create(impostor)), 'RUNNER_LABEL_NOT_MANAGED', 'the same, by the manager');
  refusedWith(decide({ ...create(impostor, tenant), operation: 'UPDATE', oldObject: plain }), 'RUNNER_LABEL_NOT_MANAGED', 'the label set by an update');
  assert.deepEqual(decide(create(plain, tenant)), { allowed: true, reason: 'NOT_MANAGED' });
  // Another namespace's Pods are not this guard's.
  assert.deepEqual(decide({ ...create(impostor, tenant), namespace: 'elsewhere' }), { allowed: true, reason: 'NOT_MANAGED' });
});

test('any other Pod using the volume is refused: another name, no labels, a Job, a read-only mount, on the same node or another', () => {
  const tenant = 'system:serviceaccount:orbit-cloud-test:default';
  const cases: Array<[string, PodAdmissionRequest, string]> = [
    ['another name, by the manager', create({ ...authorizedPod(), metadata: { ...authorizedPod().metadata, name: `${managedPodName(RUNNER)}-debug` } }), 'NOT_THE_FIXED_NAME'],
    ['another name, unlabelled, by someone else', create(podUsingTheVolume('backup'), tenant), 'NOT_THE_MANAGER'],
    ['another name, unlabelled, by the manager’s identity', create(podUsingTheVolume('backup')), 'NOT_THE_FIXED_NAME'],
    ['the fixed name, unlabelled, by someone else', create(podUsingTheVolume(managedPodName(RUNNER)), tenant), 'NOT_THE_MANAGER'],
    ['the fixed name, unlabelled and unannotated, by the manager', create(podUsingTheVolume(managedPodName(RUNNER))), 'NOT_THE_OWNER'],
    ['on the same node as the runner', create(podUsingTheVolume('same-node', { nodeName: 'node-a' }), tenant), 'NOT_THE_MANAGER'],
    ['on another node', create(podUsingTheVolume('cross-node', { nodeName: 'node-b' }), tenant), 'NOT_THE_MANAGER'],
    ['labelled as a runner', create(podUsingTheVolume('impostor', { labels: { 'app.kubernetes.io/name': 'orbit-cloud-runner' } }), tenant), 'NOT_THE_MANAGER'],
    ['read-only', create(podUsingTheVolume('reader', { readOnly: true }), tenant), 'NOT_THE_MANAGER'],
    ['a Job’s Pod', create(podUsingTheVolume('restore-job-x7k2p'), 'system:serviceaccount:kube-system:job-controller'), 'NOT_THE_MANAGER'],
  ];
  for (const [label, request, code] of cases) refusedWith(decide(request), code, label);
  // An init container's use is the Pod's: the claim is the Pod's volume, whichever container mounts it.
  const init = podUsingTheVolume('init-copy');
  init.spec.initContainers = init.spec.containers;
  init.spec.containers = [{ name: 'sleep', image: 'busybox' }];
  refusedWith(decide(create(init, tenant)), 'NOT_THE_MANAGER', 'an init container');
});

test('the manager itself is refused for anything but the reserved generation’s one create', () => {
  refusedWith(decide(create(authorizedPod(2))), 'NOT_THE_RESERVED_GENERATION', 'a stale manager’s previous generation');
  refusedWith(decide(create(authorizedPod(4))), 'NOT_THE_RESERVED_GENERATION', 'a generation never reserved');
  refusedWith(decide(create(authorizedPod()), reserved({ podUid: '55555555-5555-4555-8555-555555555555', managementState: 'READY', resourceOperationState: 'COMPLETED' })), 'NOT_RESERVED', 'a second Pod of a recorded generation');
  refusedWith(decide(create(authorizedPod()), reserved({ managementState: 'FENCING' })), 'NOT_RESERVED', 'while fencing');
  refusedWith(decide(create(authorizedPod()), reserved({ resourceOperationKind: 'CREATE_SECRET' })), 'NOT_RESERVED', 'no create pending');
  refusedWith(decide(create(authorizedPod()), reserved({ pvcUid: '66666666-6666-4666-8666-666666666666' })), 'NOT_THE_VOLUME', 'authorized for another PVC');
  refusedWith(decide(create(authorizedPod()), reserved({ ownerId: '77777777-7777-4777-8777-777777777777' })), 'NOT_THE_OWNER', 'another owner');

  const tampered = (change: (pod: Pod) => void, label: string) => {
    const pod = authorizedPod();
    change(pod);
    refusedWith(decide(create(pod)), 'NOT_THE_TEMPLATE', label);
  };
  tampered((pod) => void ((pod.spec.containers as Array<{ image: string }>)[0].image = 'busybox'), 'another image');
  tampered((pod) => void (pod.spec.hostNetwork = true), 'the host network');
  tampered((pod) => void (pod.spec.automountServiceAccountToken = true), 'a service account token');
  tampered((pod) => void ((pod.spec.containers as Array<Record<string, unknown>>)[0].securityContext = { privileged: true }), 'a privileged container');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'host', hostPath: { path: '/' } }), 'a host path');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'other', secret: { secretName: managedSecretName(OTHER_RUNNER) } }), 'another runner’s Secret');
  tampered((pod) => void (pod.spec.ephemeralContainers = [{ name: 'debug', image: profile.runner.image }]), 'an ephemeral container');
});

test('a Pod wholly on runner.image or wholly on runner.previousImage is admitted, and nothing else', async () => {
  const previous = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;
  const third = `registry.invalid/orbit-cloud-runner@sha256:${'c'.repeat(64)}`;
  const rolled = structuredClone(profile);
  Object.assign(rolled.runner, { previousImage: previous });
  const prisma = { managedRunner: { findMany: async () => [reserved()] } } as never;
  /** The manager's Pod with every container on `image`, then the runner container on `runner`. */
  const podOn = (image: string, runner = image) => {
    const pod = authorizedPod();
    for (const c of [...(pod.spec.initContainers as Array<{ image: string }>), ...(pod.spec.containers as Array<{ image: string }>)]) c.image = image;
    (pod.spec.containers as Array<{ image: string }>)[0].image = runner;
    return pod;
  };
  const review = (pod: Pod, using = rolled) => reviewPodAdmission(prisma, using, create(pod));
  const current = profile.runner.image;

  assert.deepEqual(await review(podOn(current)), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(await review(podOn(previous)), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(await review(podOn(third)), 'NOT_THE_TEMPLATE', 'a third image');
  assert.ok((authorizedPod().spec.initContainers as unknown[]).length > 0, 'the template has a container to mix with');
  refusedWith(await review(podOn(current, previous)), 'NOT_THE_TEMPLATE', 'runner on the previous image, init on the current');
  refusedWith(await review(podOn(previous, current)), 'NOT_THE_TEMPLATE', 'runner on the current image, init on the previous');

  // Without previousImage, only runner.image.
  assert.deepEqual(await review(podOn(current), profile), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(await review(podOn(previous), profile), 'NOT_THE_TEMPLATE', 'no previousImage');
});

test('with runner.stableImage pinned, a Pod wholly on runner.image, runner.previousImage or runner.stableImage is admitted, and nothing else', async () => {
  const previous = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;
  const stable = `registry.invalid/orbit-cloud-runner@sha256:${'d'.repeat(64)}`;
  const fourth = `registry.invalid/orbit-cloud-runner@sha256:${'c'.repeat(64)}`;
  const current = profile.runner.image;
  const pinned = structuredClone(profile);
  Object.assign(pinned.runner, { previousImage: previous, stableImage: stable, stableImageVersion: '0.2.0' });
  const prisma = { managedRunner: { findMany: async () => [reserved()] } } as never;
  /** The manager's Pod with every container on `image`, then the runner container on `runner`; `init` false: a wake on
   *  an initialized volume, with no init container. */
  const podOn = (image: string, runner = image, init = true) => {
    const pod = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, profile, { omitVolumeInit: !init });
    for (const c of [...((pod.spec.initContainers ?? []) as Array<{ image: string }>), ...(pod.spec.containers as Array<{ image: string }>)]) c.image = image;
    (pod.spec.containers as Array<{ image: string }>)[0].image = runner;
    return pod;
  };
  const review = (pod: Pod, using = pinned) => reviewPodAdmission(prisma, using, create(pod));
  const AUTHORIZED = { allowed: true, reason: 'AUTHORIZED' };

  for (const [label, image] of [['runner.image', current], ['runner.previousImage', previous], ['runner.stableImage', stable]]) {
    assert.deepEqual(await review(podOn(image)), AUTHORIZED, label);
    assert.deepEqual(await review(podOn(image, image, false)), AUTHORIZED, `${label}, no init container`);
  }
  refusedWith(await review(podOn(fourth)), 'NOT_THE_TEMPLATE', 'a fourth image');
  refusedWith(await review(podOn(fourth, fourth, false)), 'NOT_THE_TEMPLATE', 'a fourth image, no init container');
  // A pinned image beside one that is not, either way round.
  refusedWith(await review(podOn(stable, fourth)), 'NOT_THE_TEMPLATE', 'runner on a fourth image, init on the stable one');
  refusedWith(await review(podOn(fourth, stable)), 'NOT_THE_TEMPLATE', 'runner on the stable image, init on a fourth');
  refusedWith(await review(podOn(current, fourth)), 'NOT_THE_TEMPLATE', 'runner on a fourth image, init on the current one');
  // Two pins in one Pod: no Pod the manager makes runs some of each.
  refusedWith(await review(podOn(current, stable)), 'NOT_THE_TEMPLATE', 'runner on the stable image, init on the current');
  refusedWith(await review(podOn(stable, previous)), 'NOT_THE_TEMPLATE', 'runner on the previous image, init on the stable');

  // The Pod the manager builds for an account without Beta updates, from the stable pin, is admitted as it is.
  const built = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, pinned, { image: stable });
  assert.deepEqual(podImages(built), [stable, stable]);
  assert.deepEqual(await review(built), AUTHORIZED);

  // Without stableImage, as before: runner.image and runner.previousImage, and the stable one is refused.
  const unpinned = structuredClone(pinned);
  delete unpinned.runner.stableImage;
  delete unpinned.runner.stableImageVersion;
  assert.deepEqual(await review(podOn(current), unpinned), AUTHORIZED);
  assert.deepEqual(await review(podOn(previous), unpinned), AUTHORIZED);
  refusedWith(await review(podOn(stable), unpinned), 'NOT_THE_TEMPLATE', 'no stableImage');
});

test('the Drive is the one addition: exactly its CSI volume, mounted only by the runner as designed', () => {
  // docs/drive-technical-design.md §6.1 (B13): the Pod of a profile with the drive.
  const drivePod = (generation = 3) =>
    buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation, namespace: NS }, PVC_UID, testManagedRunnerProfile({ files: true }));
  assert.deepEqual(decide(create(drivePod())), { allowed: true, reason: 'AUTHORIZED' });
  // Without it, as before: the drive is optional.
  assert.deepEqual(decide(create(authorizedPod())), { allowed: true, reason: 'AUTHORIZED' });

  type Mount = Record<string, unknown>;
  const runnerMounts = (pod: Pod) => (pod.spec.containers as Array<{ volumeMounts: Mount[] }>)[0].volumeMounts;
  const driveMount = (pod: Pod) => runnerMounts(pod).find((m) => m.name === 'orbit-drive')!;
  const driveVolume = (pod: Pod) => pod.spec.volumes!.find((v) => v.name === 'orbit-drive') as unknown as { csi: Record<string, unknown> };
  const tampered = (change: (pod: Pod) => void, label: string) => {
    const pod = drivePod();
    change(pod);
    refusedWith(decide(create(pod)), 'NOT_THE_TEMPLATE', label);
  };
  tampered((pod) => void (driveVolume(pod).csi.volumeAttributes = { runnerId: OTHER_RUNNER }), 'another runner’s drive');
  tampered((pod) => void (driveVolume(pod).csi.volumeAttributes = { runnerId: RUNNER, extra: 'x' }), 'an attribute beyond runnerId');
  tampered((pod) => void (driveVolume(pod).csi.volumeAttributes = {}), 'no runnerId');
  tampered((pod) => void delete driveVolume(pod).csi.volumeAttributes, 'no attributes');
  tampered((pod) => void (driveVolume(pod).csi.driver = 'drive.orbit.dev.evil'), 'another CSI driver');
  tampered((pod) => void (driveVolume(pod).csi.readOnly = true), 'a read-only CSI volume');
  tampered((pod) => void (driveVolume(pod).csi.nodePublishSecretRef = { name: 'mrf-x' }), 'a publish Secret');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'orbit-drive-2', csi: { driver: 'drive.orbit.dev', volumeAttributes: { runnerId: RUNNER } } }), 'a second drive volume');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'rbd', csi: { driver: 'rbd.csi.ceph.com', volumeAttributes: {} } }), 'any other CSI volume');
  tampered((pod) => void (driveMount(pod).mountPath = '/home/orbit/Documents'), 'mounted elsewhere');
  tampered((pod) => void (driveMount(pod).mountPropagation = 'Bidirectional'), 'Bidirectional propagation');
  tampered((pod) => void delete driveMount(pod).mountPropagation, 'no propagation');
  tampered((pod) => void (driveMount(pod).readOnly = true), 'mounted read-only');
  tampered((pod) => void (driveMount(pod).subPath = 'drive'), 'a subPath');
  tampered((pod) => void (pod.spec.initContainers as Array<{ volumeMounts: Mount[] }>)[0].volumeMounts.push({ name: 'orbit-drive', mountPath: '/run/orbit-drive', mountPropagation: 'HostToContainer' }), 'mounted in the init container');
  // Everything else is as strict as before, drive or not.
  tampered((pod) => void ((pod.spec.containers as Array<Record<string, unknown>>)[0].securityContext = { privileged: true }), 'a privileged container beside the drive');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'host', hostPath: { path: '/dev/fuse' } }), 'a host path beside the drive');
  tampered((pod) => void (pod.spec.hostPID = true), 'the host pid namespace beside the drive');

  // An update may not add, change or remove it.
  const update = (after: Pod): PodAdmissionRequest => ({ ...create(after), operation: 'UPDATE', object: after, oldObject: authorizedPod() });
  refusedWith(decide(update(drivePod())), 'IMMUTABLE_IDENTITY', 'the drive added by an update');
});

// deploy/managed-runner/drive-csi/README.md, "Moving from an older driver": a Pod an apiserver from before the rename
// to Drive creates has documents.orbit.dev at /run/orbit-documents, and one from before the rename to Drive has
// files.orbit.dev at /run/orbit-files. Each is admitted while it drains, as strictly the template as a new one.
for (const [driver, volumeName, mountPath] of [
  ['documents.orbit.dev', 'orbit-documents', '/run/orbit-documents'],
  ['files.orbit.dev', 'orbit-files', '/run/orbit-files'],
] as const) {
  test(`while old Pods drain, the old driver ${driver} is admitted too, at ${mountPath} only`, () => {
    type Mount = Record<string, unknown>;
    const legacyPod = (change: (volume: { name: string; csi: Record<string, unknown> }, mount: Mount) => void = () => {}) => {
      const pod = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, testManagedRunnerProfile({ files: true }));
      const volume = pod.spec.volumes!.find((v) => v.name === 'orbit-drive') as unknown as { name: string; csi: Record<string, unknown> };
      const mount = (pod.spec.containers as Array<{ volumeMounts: Mount[] }>)[0].volumeMounts.find((m) => m.name === 'orbit-drive')!;
      volume.name = volumeName;
      volume.csi.driver = driver;
      mount.name = volumeName;
      mount.mountPath = mountPath;
      change(volume, mount);
      return pod;
    };
    assert.deepEqual(decide(create(legacyPod())), { allowed: true, reason: 'AUTHORIZED' });
    // An old Pod's own updates (the manager taking its finalizer off, a label) are not refused either.
    const old = legacyPod();
    const relabelled = legacyPod();
    relabelled.metadata.labels = { ...relabelled.metadata.labels, touched: 'yes' };
    assert.deepEqual(decide({ ...create(relabelled), operation: 'UPDATE', object: relabelled, oldObject: old }), { allowed: true, reason: 'UNCHANGED' });
    // Nor is it changed to the new driver by an update: a Pod's volumes are fixed.
    const renewed = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, testManagedRunnerProfile({ files: true }));
    refusedWith(decide({ ...create(renewed), operation: 'UPDATE', object: renewed, oldObject: old }), 'IMMUTABLE_IDENTITY', 'an old Pod moved to the new driver by an update');

    // Each driver only at its own path, and the old one no looser than the new one.
    for (const other of ['/run/orbit-drive', '/run/orbit-documents', '/run/orbit-files'].filter((p) => p !== mountPath)) {
      refusedWith(decide(create(legacyPod((_, mount) => void (mount.mountPath = other)))), 'NOT_THE_TEMPLATE', `${driver} at ${other}`);
    }
    const newAtOldPath = buildManagedPod({ ownerId: OWNER, runnerId: RUNNER, generation: 3, namespace: NS }, PVC_UID, testManagedRunnerProfile({ files: true }));
    (newAtOldPath.spec.containers as Array<{ volumeMounts: Mount[] }>)[0].volumeMounts.find((m) => m.name === 'orbit-drive')!.mountPath = mountPath;
    refusedWith(decide(create(newAtOldPath)), 'NOT_THE_TEMPLATE', `drive.orbit.dev at ${mountPath}`);
    refusedWith(decide(create(legacyPod((volume) => void (volume.csi.volumeAttributes = { runnerId: OTHER_RUNNER })))), 'NOT_THE_TEMPLATE', 'another runner’s old drive');
    refusedWith(decide(create(legacyPod((volume) => void (volume.csi.driver = `${driver}.evil`)))), 'NOT_THE_TEMPLATE', 'a look-alike of the old driver');
    refusedWith(decide(create(legacyPod((volume) => void (volume.csi.readOnly = true)))), 'NOT_THE_TEMPLATE', 'a read-only old drive');
    refusedWith(decide(create(legacyPod((_, mount) => void (mount.mountPropagation = 'Bidirectional')))), 'NOT_THE_TEMPLATE', 'the old drive with Bidirectional propagation');
    refusedWith(decide(create(legacyPod((_, mount) => void (mount.mountPath = '/home/orbit/Drive')))), 'NOT_THE_TEMPLATE', 'the old drive mounted elsewhere');
    const both = legacyPod();
    both.spec.volumes!.push({ name: 'orbit-drive', csi: { driver: 'drive.orbit.dev', volumeAttributes: { runnerId: RUNNER } } });
    refusedWith(decide(create(both)), 'NOT_THE_TEMPLATE', 'both drivers in one Pod');
  });
}

test('volumes are resolved from the database, never from the Pod: unknown, aliased and doubled claims are refused', () => {
  const tenant = 'system:serviceaccount:orbit-cloud-test:default';
  refusedWith(decide(create(podUsingTheVolume('x'), tenant), null), 'UNMAPPED_MANAGED_CLAIM', 'a managed name no mapping owns');
  const both = podUsingTheVolume('both');
  both.spec.volumes!.push({ name: 'other', persistentVolumeClaim: { claimName: managedPvcName(OTHER_RUNNER) } });
  const decision = decidePodAdmission(create(both, tenant), new Map([[managedPvcName(RUNNER), reserved()], [managedPvcName(OTHER_RUNNER), null]]), policy);
  refusedWith(decision, 'MULTIPLE_MANAGED_CLAIMS', 'two managed volumes');
  // A generic ephemeral volume whose claim would be `<pod>-<volume>`, named to collide with the data volume.
  const alias: Pod = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: 'mr-data', namespace: NS },
    spec: { containers: [{ name: 'c', image: 'busybox' }], volumes: [{ name: RUNNER, ephemeral: { volumeClaimTemplate: { spec: {} } } }] },
  };
  refusedWith(decide(create(alias, tenant)), 'NOT_THE_MANAGER', 'an ephemeral claim named like the data volume');
  // A Pod with no managed volume, or in another namespace (where these claims cannot be named), is not this guard's business.
  assert.deepEqual(decide(create({ ...podUsingTheVolume('x'), spec: { containers: [{ name: 'c', image: 'busybox' }] } }, tenant)), { allowed: true, reason: 'NOT_MANAGED' });
  assert.deepEqual(decide(create(podUsingTheVolume('x'), tenant, { namespace: 'elsewhere' })), { allowed: true, reason: 'NOT_MANAGED' });
});

test('an update may not change the Pod’s volumes, images or identity, nor add an ephemeral container', () => {
  const before = { ...authorizedPod(), metadata: { ...authorizedPod().metadata, uid: 'pod-uid' } };
  const update = (after: Pod, subResource?: string): PodAdmissionRequest => ({
    ...create(after, 'system:serviceaccount:kube-system:generic-garbage-collector'),
    operation: 'UPDATE',
    oldObject: before,
    ...(subResource ? { subResource } : {}),
  });
  const recorded = reserved({ podUid: 'pod-uid', managementState: 'READY', resourceOperationState: 'COMPLETED' });
  const relabelled = structuredClone(before);
  relabelled.metadata.labels = { ...relabelled.metadata.labels, extra: 'x' };
  assert.deepEqual(decide(update(relabelled), recorded), { allowed: true, reason: 'UNCHANGED' });
  const regenerated = structuredClone(before);
  regenerated.metadata.annotations!['orbit.dev/generation'] = '4';
  refusedWith(decide(update(regenerated), recorded), 'IMMUTABLE_IDENTITY', 'a new generation annotation');
  const reimaged = structuredClone(before);
  (reimaged.spec.containers as Array<{ image: string }>)[0].image = 'busybox';
  refusedWith(decide(update(reimaged), recorded), 'IMMUTABLE_IDENTITY', 'another image');
  const debugged = structuredClone(before);
  debugged.spec.ephemeralContainers = [{ name: 'debugger', image: 'busybox' }];
  refusedWith(decide(update(debugged, 'ephemeralcontainers'), recorded), 'EPHEMERAL_CONTAINER', 'kubectl debug');
});

test('a refusal is an AdmissionReview v1 answer the manager’s probe can recognise; an admission echoes the uid', () => {
  assert.deepEqual(admissionReviewResponse('review-uid', { allowed: true, reason: 'AUTHORIZED' }), {
    apiVersion: 'admission.k8s.io/v1',
    kind: 'AdmissionReview',
    response: { uid: 'review-uid', allowed: true },
  });
  const refused = admissionReviewResponse('review-uid', { allowed: false, code: 'NOT_THE_MANAGER', message: 'only the manager' });
  assert.equal(refused.response.allowed, false);
  assert.equal(refused.response.uid, 'review-uid');
  assert.equal((refused.response as { status: { code: number } }).status.code, 403);
  assert.match((refused.response as { status: { message: string } }).status.message, new RegExp(`^${MANAGED_ADMISSION_DENIAL_MARKER}: NOT_THE_MANAGER: `));
});

test('the template: every Pod create and update in the managed namespace, failurePolicy Fail, no label selector', () => {
  const template = JSON.parse(readFileSync(path.join(DEPLOY, 'admission/pod-admission-webhook.template.json'), 'utf8'));
  assert.equal(template.kind, 'ValidatingWebhookConfiguration');
  assert.equal(template.apiVersion, 'admissionregistration.k8s.io/v1');
  assert.equal(template.webhooks.length, 1);
  const [webhook] = template.webhooks;
  assert.equal(webhook.name, FAKE_ADMISSION_WEBHOOK_NAME, 'the fake API server names it as the real one does');
  assert.equal(webhook.failurePolicy, 'Fail', 'a webhook that cannot answer refuses the Pod');
  assert.equal(webhook.sideEffects, 'None', 'so the manager’s dry-run probe reaches it');
  assert.equal(webhook.matchPolicy, 'Equivalent');
  assert.ok(webhook.timeoutSeconds > 0 && webhook.timeoutSeconds <= 10);
  assert.deepEqual(webhook.admissionReviewVersions, ['v1']);
  assert.equal(webhook.objectSelector, undefined, 'labels are the Pod’s own word: they select nothing here');
  assert.deepEqual(Object.keys(webhook.namespaceSelector.matchLabels), ['kubernetes.io/metadata.name']);
  assert.deepEqual(webhook.rules, [{
    apiGroups: [''],
    apiVersions: ['v1'],
    operations: ['CREATE', 'UPDATE'],
    resources: ['pods', 'pods/ephemeralcontainers'],
    scope: 'Namespaced',
  }]);
  const route = `/api/${Reflect.getMetadata(PATH_METADATA, ManagedRunnerAdmissionController)}`;
  assert.equal(new URL(webhook.clientConfig.url.replace('__AUTHORIZED_TEST_ORBIT_HOST__', 'orbit.invalid')).pathname, route);
  assert.equal(webhook.clientConfig.service, undefined);
});

/** The guard and controller as Nest runs them, with a request and nothing else. */
function http(headers: Record<string, string> = {}): ExecutionContext {
  return { switchToHttp: () => ({ getRequest: () => ({ headers }) }) } as unknown as ExecutionContext;
}

const ON = { enabled: true, problem: null } as const;
const OFF = { enabled: false, problem: null } as const;
const available = { available: true, profile } as unknown as ManagedRunnerRuntime;
const bearer = { authorization: `Bearer ${TEST_ADMISSION_WEBHOOK_TOKEN}` };

test('the webhook fails closed: off 404, unavailable 503, no or a wrong token 401 — before anything is read', () => {
  assert.deepEqual(Reflect.getMetadata(GUARDS_METADATA, ManagedRunnerAdmissionController), [ManagedRunnerAdmissionGuard]);
  const status = (gate: typeof ON | typeof OFF, runtime: ManagedRunnerRuntime | null, headers: Record<string, string>) => {
    try {
      new ManagedRunnerAdmissionGuard(gate, runtime).canActivate(http(headers));
      return 200;
    } catch (error) {
      return (error as { getStatus(): number }).getStatus();
    }
  };
  assert.equal(status(OFF, null, bearer), 404, 'switched off: as a server without the feature');
  assert.equal(status(OFF, available, bearer), 404, 'switched off, whatever else is configured');
  assert.equal(status(ON, null, bearer), 503);
  assert.equal(status(ON, { available: false, problems: ['no profile'] }, bearer), 503);
  assert.equal(status(ON, available, {}), 401);
  assert.equal(status(ON, available, { authorization: 'Bearer wrong' }), 401);
  assert.equal(status(ON, available, { authorization: sha256(TEST_ADMISSION_WEBHOOK_TOKEN) }), 401, 'the hash is not the token');
  assert.equal(status(ON, available, bearer), 200);
});

test('the webhook fails closed: a malformed review is 400, a database that fails is an error — never an admission', async () => {
  const calls: unknown[] = [];
  const prisma = {
    managedRunner: {
      findMany: async (query: unknown) => {
        calls.push(query);
        return [{ ...reserved() }];
      },
    },
  };
  const controller = new ManagedRunnerAdmissionController(prisma as never, available);
  const review = (request: unknown) => ({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', request });
  for (const body of [null, {}, review(null), review({ operation: 'CREATE' }), { kind: 'AdmissionReview', request: create(authorizedPod()) }]) {
    await assert.rejects(controller.review(body as never), (e: any) => e.getStatus() === 400, JSON.stringify(body));
  }
  assert.equal(calls.length, 0, 'nothing was read for a review that is not one');

  const admitted = await controller.review(review(create(authorizedPod())) as never);
  assert.deepEqual(admitted.response, { uid: 'review-uid', allowed: true });
  assert.deepEqual((calls[0] as { where: unknown }).where, {
    clusterKey: profile.clusterKey,
    namespace: NS,
    pvcName: { in: [managedPvcName(RUNNER)] },
  }, 'ownership is looked up by the claim, in this cluster and namespace');
  const said: string[][] = [];
  controller.log = { log: (line: string) => said.push(['log', line]), warn: (line: string) => said.push(['warn', line]) } as never;
  const refused = await controller.review(review(create(podUsingTheVolume('other'), 'system:serviceaccount:orbit-cloud-test:default')) as never);
  assert.equal(refused.response.allowed, false);
  assert.equal(said.length, 1, 'a refusal is said once; the admission above was not');
  assert.equal(said[0][0], 'warn');
  assert.match(said[0][1], /^refused CREATE of Pod [^/]+\/other by system:serviceaccount:[^:]+:default: NOT_THE_MANAGER: .* \(images .+; pinned .+\)$/);
  await controller.review(review({ ...create(podUsingTheVolume('probe')), dryRun: true }) as never);
  assert.deepEqual(said[1]?.[0], 'log', "the manager's dry-run probe is refused quietly");
  assert.match(said[1][1], /^refused CREATE \(dry run\) of Pod /);

  const failing = new ManagedRunnerAdmissionController({ managedRunner: { findMany: async () => { throw new Error('database down'); } } } as never, available);
  await assert.rejects(failing.review(review(create(authorizedPod())) as never), /database down/);
  const unavailable = new ManagedRunnerAdmissionController(prisma as never, null);
  await assert.rejects(unavailable.review(review(create(authorizedPod())) as never), (e: any) => e.getStatus() === 503);
});

test('a Pod without init-volume (omitted or empty initContainers) is admitted and enforces every invariant identically', async () => {
  const driveProfile = testManagedRunnerProfile({ files: true });
  const noInitPod = (generation = 3, withDrive = false) =>
    buildManagedPod(
      { ownerId: OWNER, runnerId: RUNNER, generation, namespace: NS },
      PVC_UID,
      withDrive ? driveProfile : profile,
      { omitVolumeInit: true },
    );
  assert.equal('initContainers' in noInitPod().spec, false);
  assert.deepEqual(decide(create(noInitPod())), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decide(create(noInitPod(3, true))), { allowed: true, reason: 'AUTHORIZED' });

  // Explicit empty initContainers array is admitted identically.
  const emptyInit = noInitPod(3, true);
  emptyInit.spec.initContainers = [];
  assert.deepEqual(decide(create(emptyInit)), { allowed: true, reason: 'AUTHORIZED' });

  // Single-writer checks are unchanged without initContainers.
  refusedWith(decide(create(noInitPod(), 'system:serviceaccount:orbit-cloud-test:default')), 'NOT_THE_MANAGER', 'non-manager without initContainers');
  refusedWith(decide(create({ ...noInitPod(), metadata: { ...noInitPod().metadata, name: `${managedPodName(RUNNER)}-extra` } })), 'NOT_THE_FIXED_NAME', 'wrong name without initContainers');
  refusedWith(decide(create(noInitPod(2))), 'NOT_THE_RESERVED_GENERATION', 'wrong generation without initContainers');
  refusedWith(decide(create(noInitPod()), reserved({ managementState: 'READY', podUid: '55555555-5555-4555-8555-555555555555', resourceOperationState: 'COMPLETED' })), 'NOT_RESERVED', 'unreserved without initContainers');
  refusedWith(decide(create(noInitPod()), reserved({ pvcUid: '66666666-6666-4666-8666-666666666666' })), 'NOT_THE_VOLUME', 'wrong PVC UID without initContainers');

  // Template, image, volume, and Drive CSI invariants hold identically without initContainers.
  const tampered = (change: (pod: Pod) => void, label: string, withDrive = false) => {
    const pod = noInitPod(3, withDrive);
    change(pod);
    refusedWith(decide(create(pod)), 'NOT_THE_TEMPLATE', label);
  };
  tampered((pod) => void ((pod.spec.containers as Array<{ image: string }>)[0].image = 'busybox'), 'wrong runner image without initContainers');
  tampered((pod) => void (pod.spec.containers = []), 'no containers at all');
  tampered((pod) => void ((pod.spec.containers as Array<Record<string, unknown>>)[0].securityContext = { privileged: true }), 'privileged runner without initContainers');
  tampered((pod) => void (pod.spec.hostNetwork = true), 'hostNetwork without initContainers');
  tampered((pod) => void (pod.spec.automountServiceAccountToken = true), 'service account token without initContainers');
  tampered((pod) => void (pod.spec.ephemeralContainers = [{ name: 'debug', image: profile.runner.image }]), 'ephemeral container without initContainers');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'host', hostPath: { path: '/' } }), 'hostPath without initContainers');
  tampered((pod) => void pod.spec.volumes!.push({ name: 'other', secret: { secretName: managedSecretName(OTHER_RUNNER) } }), 'other runner Secret without initContainers');
  tampered((pod) => {
    const volume = pod.spec.volumes!.find((v) => v.name === 'orbit-drive') as unknown as { csi: Record<string, unknown> };
    volume.csi.volumeAttributes = { runnerId: OTHER_RUNNER };
  }, 'other runner Drive CSI without initContainers', true);
  tampered((pod) => {
    const mount = (pod.spec.containers as Array<{ volumeMounts: Array<Record<string, unknown>> }>)[0].volumeMounts.find((m) => m.name === 'orbit-drive')!;
    mount.mountPropagation = 'Bidirectional';
  }, 'wrong Drive CSI propagation without initContainers', true);

  // runner.previousImage is admitted without initContainers, and a third image is refused.
  const previous = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;
  const rolled = structuredClone(profile);
  Object.assign(rolled.runner, { previousImage: previous });
  const prisma = { managedRunner: { findMany: async () => [reserved()] } } as never;
  const prevPod = noInitPod();
  (prevPod.spec.containers as Array<{ image: string }>)[0].image = previous;
  assert.deepEqual(await reviewPodAdmission(prisma, rolled, create(prevPod)), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(await reviewPodAdmission(prisma, profile, create(prevPod)), 'NOT_THE_TEMPLATE', 'previousImage when not configured');

  // UPDATE immutability holds identically without initContainers.
  const before = { ...noInitPod(), metadata: { ...noInitPod().metadata, uid: 'pod-uid' } };
  const recorded = reserved({ podUid: 'pod-uid', managementState: 'READY', resourceOperationState: 'COMPLETED' });
  const update = (after: Pod, subResource?: string): PodAdmissionRequest => ({
    ...create(after, 'system:serviceaccount:kube-system:generic-garbage-collector'),
    operation: 'UPDATE',
    oldObject: before,
    ...(subResource ? { subResource } : {}),
  });
  const relabelled = structuredClone(before);
  relabelled.metadata.labels = { ...relabelled.metadata.labels, extra: 'x' };
  assert.deepEqual(decide(update(relabelled), recorded), { allowed: true, reason: 'UNCHANGED' });
  const addedInit = structuredClone(before);
  addedInit.spec.initContainers = [{ name: 'private-volume-directories', image: profile.runner.image }];
  refusedWith(decide(update(addedInit), recorded), 'IMMUTABLE_IDENTITY', 'adding an initContainer on update');
  const reimaged = structuredClone(before);
  (reimaged.spec.containers as Array<{ image: string }>)[0].image = 'busybox';
  refusedWith(decide(update(reimaged), recorded), 'IMMUTABLE_IDENTITY', 'changing image on update without initContainers');
  const withDrive = structuredClone(noInitPod(3, true));
  withDrive.metadata.uid = 'pod-uid';
  refusedWith(decide(update(withDrive), recorded), 'IMMUTABLE_IDENTITY', 'adding Drive volume on update without initContainers');
  const debugged = structuredClone(before);
  debugged.spec.ephemeralContainers = [{ name: 'debugger', image: profile.runner.image }];
  refusedWith(decide(update(debugged, 'ephemeralcontainers'), recorded), 'EPHEMERAL_CONTAINER', 'adding ephemeral container without initContainers');
});
