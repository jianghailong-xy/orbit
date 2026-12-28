/**
 * Hosted services admission (docs/cloud-services-design.md §3.3, §3.4; milestone S1):
 *   - service Pod admission (`decideServicePodAdmission`): only the exact service run/unpack Pod shapes from
 *     `orbit-service-manager` are admitted; any secret env var, `envFrom`, Kubernetes Secret volume, hostPath,
 *     privileged container, wrong RuntimeClass, wrong DNS, or mutation is refused;
 *   - service exec admission (`decideServiceExecAdmission`): strictly limited to the service manager's
 *     `/.orbit/init ctl configure-service` call on an active run Pod with `stdin: true, tty: false`; shells,
 *     agent exec/cp commands, extra argv args, `pods/attach`, `pods/portforward`, and cross-namespace execs
 *     are refused;
 *   - service NetworkPolicy admission (`decideServiceExposePolicyAdmission`): admits only `expose-<serviceId>`
 *     CREATE/DELETE backed by an active service route; refuses `sandbox-egress` and any UPDATE;
 *   - cluster kit manifests (`deploy/managed-runner/services/` and `deploy/managed-runner/preview/network-policy.template.json`):
 *     verify namespace, O3 `service-budget` quota, RBAC (no secrets/quotas), byte-identical `sandbox-egress` spec
 *     copy, webhook configurations, and edge egress extended to `orbit-cloud-services`.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ManagedServiceState } from '@prisma/client';

import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { NetworkPolicy, Pod } from './kube-client';
import {
  decidePodExecAdmission,
  decideServiceExecAdmission,
  decideServiceExposePolicyAdmission,
  decideServicePodAdmission,
  noServicesDecision,
  type PodAdmissionDecision,
  type PodAdmissionRequest,
  type ServiceAdmissionPolicy,
  type ServiceAdmissionRow,
  type ServiceExecRow,
  type ServiceExposePolicyRow,
} from './managed-runner-admission';
import { ManagedRunnerAdmissionController } from './managed-runner-admission.controller';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { SERVICE_NAMESPACE, parseManagedRunnerProfile } from './managed-runner-profile';
import {
  SERVICE_CONFIGURE_COMMAND,
  SERVICE_COPY_CONTAINER,
  serviceImportCommand,
  SERVICE_RUN_CONTAINER,
  SERVICE_BACKUP_COMMAND,
  SERVICE_LOG_COLLECT_COMMAND,
  buildServiceBackupPod,
  buildServiceExposePolicy,
  buildServiceRunPod,
  buildServiceUnpackPod,
  serviceBackupPodName,
  serviceBackupPvcName,
  serviceCopyPodName,
  serviceOfExposePolicy,
  servicePodOfName,
  servicePvcName,
  serviceRunPodName,
  serviceUnpackPodName,
} from './managed-service-pods';
import type { PolicyAdmissionRequest } from './sandbox-mount-direct';
import type { ServiceFill, ServiceVolume } from './service-components';

const REPO = path.resolve(__dirname, '../../../..');
const json = (relative: string) => JSON.parse(readFileSync(path.join(REPO, relative), 'utf8'));
const SERVICES_DIR = 'deploy/managed-runner/services';

const profile = testManagedRunnerProfile({ sandbox: true, services: true });
const sandbox = profile.sandbox!;
const services = profile.services!;
const NS = services.context.namespace;
const MANAGER = services.context.username;
const ID = '0196a3c4-1b2d-7e3f-8a4b-5c6d7e8f9a0b';
const OTHER_ID = '0196a3c4-1b2d-7e3f-8a4b-000000000000';
const POD_UID = '6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DIGEST = `sha256:${'f'.repeat(64)}`;
const EDGE = sandbox.preview!.edgeNamespace;

const podPolicy: ServiceAdmissionPolicy = {
  sandbox,
  services,
  deploymentId: profile.environmentId,
  enabled: true,
};

/** An App with one component, whose files are still to be put on the volume. */
function oneComponent(over: Partial<ServiceFill> = {}): ServiceVolume {
  const next: ServiceFill = {
    name: 'web', sourceKind: 'IMAGE', sourceSandboxId: null, imageRef: 'ghcr.io/example/api:1.0', imageDigest: DIGEST,
    rootDir: `releases/${ID}`, previousRootDir: null, keepRoots: [], folders: [], ...over,
  };
  return { pvcName: servicePvcName(ID), components: [{ name: next.name, rootDir: next.rootDir, folders: next.folders }], next };
}

function serviceRow(state: ManagedServiceState, over: Partial<ServiceAdmissionRow> = {}): ServiceAdmissionRow {
  return {
    id: ID,
    deploymentId: profile.environmentId,
    ...oneComponent(),
    reservedCpu: 250,
    reservedMemoryMiB: 1024,
    reservedEphemeralMiB: 1024,
    reservedPods: 1,
    state,
    ...over,
  };
}

/** Add k3s API server defaults to a built Pod so it mirrors what a real AdmissionReview delivers. */
function withApiDefaults(pod: Pod): Pod {
  const copy = structuredClone(pod);
  const spec = copy.spec as Record<string, any>;
  spec.schedulerName ??= 'default-scheduler';
  spec.securityContext ??= {};
  spec.serviceAccountName ??= 'default';
  spec.serviceAccount ??= 'default';
  spec.priority ??= 0;
  spec.preemptionPolicy ??= 'PreemptLowerPriority';
  spec.terminationGracePeriodSeconds ??= 30;
  spec.tolerations ??= [
    { key: 'node.kubernetes.io/not-ready', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
    { key: 'node.kubernetes.io/unreachable', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 300 },
  ];
  for (const list of ['initContainers', 'containers'] as const) {
    if (!Array.isArray(spec[list])) continue;
    for (const c of spec[list]) {
      c.terminationMessagePath ??= '/dev/termination-log';
      c.terminationMessagePolicy ??= 'File';
    }
  }
  return copy;
}

function createPodReq(pod: Pod, over: Partial<PodAdmissionRequest> = {}): PodAdmissionRequest {
  return {
    uid: 'svc-review-uid',
    resource: { group: '', version: 'v1', resource: 'pods' },
    operation: 'CREATE',
    namespace: NS,
    name: pod.metadata.name,
    userInfo: { username: MANAGER },
    object: withApiDefaults(pod),
    oldObject: null,
    ...over,
  };
}

function refusedWith(decision: PodAdmissionDecision, code: string, label: string) {
  assert.equal(decision.allowed, false, `${label}: unexpectedly admitted`);
  assert.equal(!decision.allowed && decision.code, code, `${label}: got ${JSON.stringify(decision)}`);
}

test('service Pod naming and profile validation', () => {
  assert.equal(NS, SERVICE_NAMESPACE);
  assert.deepEqual(servicePodOfName(serviceRunPodName(ID)), { kind: 'run', id: ID });
  assert.deepEqual(servicePodOfName(serviceUnpackPodName(ID)), { kind: 'unpack', id: ID });
  for (const bad of [`svc-${ID}`, `svc-${ID}-shell`, `sandbox-${ID}-run`, `svc-${ID.toUpperCase()}-run`, undefined]) {
    assert.equal(servicePodOfName(bad), null, String(bad));
  }

  const parsed = parseManagedRunnerProfile(profile);
  assert.equal(parsed.ok, true, JSON.stringify(parsed));

  const badNs = structuredClone(profile);
  badNs.services!.context.namespace = 'orbit-cloud-sandboxes';
  assert.equal(parseManagedRunnerProfile(badNs).ok, false);

  const sharedUser = structuredClone(profile);
  sharedUser.services!.context.username = sandbox.context.username;
  assert.equal(parseManagedRunnerProfile(sharedUser).ok, false);

  const noSandbox = structuredClone(profile);
  delete noSandbox.sandbox;
  assert.equal(parseManagedRunnerProfile(noSandbox).ok, false);
});

test('service Pod admission admits only exact run and unpack shapes from orbit-service-manager', () => {
  const runPod = buildServiceRunPod(serviceRow('DEPLOYING'), sandbox);
  const unpackPod = buildServiceUnpackPod(serviceRow('PROVISIONING'), sandbox);

  assert.deepEqual(decideServicePodAdmission(createPodReq(runPod), serviceRow('DEPLOYING'), podPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServicePodAdmission(createPodReq(runPod), serviceRow('RUNNING'), podPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServicePodAdmission(createPodReq(runPod), serviceRow('QUEUED', { queuedFrom: 'DEPLOYING' }), podPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServicePodAdmission(createPodReq(unpackPod), serviceRow('PROVISIONING'), podPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServicePodAdmission(createPodReq(unpackPod), serviceRow('DEPLOYING'), podPolicy), { allowed: true, reason: 'AUTHORIZED' });

  // No secrets or envFrom or Kubernetes Secret volumes exist in the built run Pod.
  const runContainer = (runPod.spec.containers as Array<Record<string, any>>)[0];
  assert.deepEqual(runContainer.env.map((e: { name: string }) => e.name), ['ORBIT_SANDBOX_PROBE_TARGETS']);
  assert.equal(runContainer.envFrom, undefined);
  assert.equal((runPod.spec.volumes as Array<Record<string, any>>).some((v) => v.secret !== undefined), false);

  // Refusals: wrong actor, switch off, bad name, wrong state, no reservation, wrong deployment, no services section.
  refusedWith(decideServicePodAdmission(createPodReq(runPod, { userInfo: { username: sandbox.context.username } }), serviceRow('DEPLOYING'), podPolicy), 'NOT_THE_MANAGER', 'sandbox manager');
  refusedWith(decideServicePodAdmission(createPodReq(runPod, { userInfo: { username: profile.admission.managerUsername } }), serviceRow('DEPLOYING'), podPolicy), 'NOT_THE_MANAGER', 'runner manager');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('DEPLOYING'), { ...podPolicy, enabled: false }), 'SERVICES_OFF', 'switch off');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), null, podPolicy), 'NO_SUCH_SERVICE', 'missing row');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('DEPLOYING', { deploymentId: 'other' }), podPolicy), 'NOT_THIS_DEPLOYMENT', 'other deployment');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('STOPPED'), podPolicy), 'NOT_EXPECTED_NOW', 'stopped service');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('AWAITING_SECRETS'), podPolicy), 'NOT_EXPECTED_NOW', 'awaiting secrets');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('CRASH_LOOP'), podPolicy), 'NOT_EXPECTED_NOW', 'crash loop');
  refusedWith(decideServicePodAdmission(createPodReq(runPod), serviceRow('DEPLOYING', { reservedPods: 0 }), podPolicy), 'NOT_RESERVED', 'no reservation');
  refusedWith(decideServicePodAdmission(createPodReq(unpackPod), serviceRow('RUNNING'), podPolicy), 'NOT_EXPECTED_NOW', 'unpack while running');
  refusedWith(decideServicePodAdmission(createPodReq(unpackPod), serviceRow('PROVISIONING', oneComponent({ imageDigest: null })), podPolicy), 'NO_DIGEST', 'no digest');
  refusedWith(noServicesDecision(), 'NO_SERVICES', 'no services profile');

  // Shape & secret-isolation mutations must every one be refused.
  const mutate = (base: Pod, fn: (p: any) => void) => {
    const p = withApiDefaults(base);
    fn(p);
    return createPodReq(base, { object: p });
  };
  const mutations: Array<[string, Pod, (p: any) => void, string]> = [
    ['secret env var in Pod spec', runPod, (p) => p.spec.containers[0].env.push({ name: 'API_KEY', value: 'sk_live_leak' }), 'NOT_THE_SERVICE_SHAPE'],
    ['secretKeyRef env var in Pod spec', runPod, (p) => p.spec.containers[0].env.push({ name: 'API_KEY', valueFrom: { secretKeyRef: { name: 's', key: 'k' } } }), 'NOT_THE_SERVICE_SHAPE'],
    ['envFrom Secret', runPod, (p) => { p.spec.containers[0].envFrom = [{ secretRef: { name: 'svc-secret' } }]; }, 'SERVICE_SECRET_IN_POD_SPEC'],
    ['Kubernetes Secret volume', runPod, (p) => p.spec.volumes.push({ name: 'sec', secret: { secretName: 'svc-secret' } }), 'SERVICE_SECRET_IN_POD_SPEC'],
    ['hostPath volume', runPod, (p) => p.spec.volumes.push({ name: 'h', hostPath: { path: '/' } }), 'NOT_THE_SERVICE_SHAPE'],
    ['hostNetwork', runPod, (p) => { p.spec.hostNetwork = true; }, 'NOT_THE_SERVICE_SHAPE'],
    ['privileged container', runPod, (p) => { p.spec.containers[0].securityContext.privileged = true; }, 'NOT_THE_SERVICE_SHAPE'],
    ['wrong RuntimeClass', runPod, (p) => { p.spec.runtimeClassName = 'runc'; }, 'NOT_THE_SERVICE_SHAPE'],
    ['cluster DNS', runPod, (p) => { p.spec.dnsPolicy = 'ClusterFirst'; }, 'NOT_THE_SERVICE_SHAPE'],
    ['service account token mounted', runPod, (p) => { p.spec.automountServiceAccountToken = true; }, 'NOT_THE_SERVICE_SHAPE'],
    ['service links enabled', runPod, (p) => { p.spec.enableServiceLinks = true; }, 'NOT_THE_SERVICE_SHAPE'],
    ['different image', runPod, (p) => { p.spec.containers[0].image = 'alpine:latest'; }, 'NOT_THE_SERVICE_SHAPE'],
    ['different command', runPod, (p) => { p.spec.containers[0].command = ['/bin/sh']; }, 'NOT_THE_SERVICE_SHAPE'],
    ['extra capability', runPod, (p) => { p.spec.containers[0].securityContext.capabilities.add = ['SYS_ADMIN', 'NET_ADMIN']; }, 'NOT_THE_SERVICE_SHAPE'],
    ['another service PVC', runPod, (p) => { p.spec.volumes[0].persistentVolumeClaim.claimName = servicePvcName(OTHER_ID); }, 'NOT_THE_SERVICE_SHAPE'],
    ['unpack container entrypoint override', unpackPod, (p) => { p.spec.containers[0].command = ['/bin/sh', '-c', 'id']; }, 'NOT_THE_SERVICE_SHAPE'],
  ];
  for (const [label, base, fn, code] of mutations) {
    refusedWith(decideServicePodAdmission(mutate(base, fn), serviceRow('DEPLOYING'), podPolicy), code, label);
  }

  // A service on the clone it returned to, and one that keeps folders: the row says the volume, the release and the folders.
  const uploads = { name: 'uploads', path: '/app/uploads', component: 'web' };
  const kept = { folders: [uploads], previousRootDir: 'rootfs' };
  const clone = `${servicePvcName(ID)}-r2`;
  for (const [build, state] of [[buildServiceRunPod, 'DEPLOYING'], [buildServiceUnpackPod, 'DEPLOYING']] as const) {
    const row = serviceRow(state, { ...oneComponent(kept), pvcName: clone });
    const pod = build(row, sandbox);
    assert.deepEqual(decideServicePodAdmission(createPodReq(pod), row, podPolicy), { allowed: true, reason: 'AUTHORIZED' });
    refusedWith(decideServicePodAdmission(createPodReq(pod), serviceRow(state, oneComponent(kept)), podPolicy), 'NOT_THE_SERVICE_SHAPE', 'a volume the row does not name');
    refusedWith(decideServicePodAdmission(createPodReq(pod), serviceRow(state, { ...oneComponent({ ...kept, folders: [] }), pvcName: clone }), podPolicy), 'NOT_THE_SERVICE_SHAPE', 'a folder the row does not list');
    refusedWith(decideServicePodAdmission(createPodReq(pod), serviceRow(state, { ...oneComponent({ ...kept, rootDir: 'rootfs' }), pvcName: clone }), podPolicy), 'NOT_THE_SERVICE_SHAPE', 'a release that is not the target');
  }
  for (const pvcName of [servicePvcName(OTHER_ID), `${servicePvcName(OTHER_ID)}-r2`, `${servicePvcName(ID)}-r`, `${servicePvcName(ID)}-r0`, `${servicePvcName(ID)}-r2-r3`, `${servicePvcName(ID)}-x-r2`, `x${servicePvcName(ID)}`]) {
    const row = serviceRow('DEPLOYING', { pvcName });
    refusedWith(decideServicePodAdmission(createPodReq(buildServiceRunPod(row, sandbox)), row, podPolicy), 'NOT_THE_VOLUME', pvcName);
  }

  // Several components: every root and folder with the component it belongs to, and no other component's folder on it.
  const web = { name: 'web', rootDir: `releases/${ID}`, folders: [uploads] };
  const db = { name: 'db', rootDir: `releases/${OTHER_ID}`, folders: [{ name: 'db-data', path: '/var/lib/postgresql/data', component: 'db' }] };
  const app = serviceRow('DEPLOYING', { components: [web, db], next: null });
  const appPod = buildServiceRunPod(app, sandbox);
  assert.deepEqual((appPod.spec.containers as { command: string[] }[])[0].command, [
    '/.orbit/init', 'serve',
    '--component', 'web', '--root', web.rootDir, '--folder', 'uploads=/app/uploads',
    '--component', 'db', '--root', db.rootDir, '--folder', 'db-data=/var/lib/postgresql/data',
  ]);
  assert.deepEqual(decideServicePodAdmission(createPodReq(appPod), app, podPolicy), { allowed: true, reason: 'AUTHORIZED' });
  const swapped = serviceRow('DEPLOYING', { components: [{ ...web, folders: [...web.folders, ...db.folders] }, { ...db, folders: [] }], next: null });
  refusedWith(decideServicePodAdmission(createPodReq(buildServiceRunPod(swapped, sandbox)), app, podPolicy), 'NOT_THE_SERVICE_SHAPE', "the database's folder in web");
  refusedWith(decideServicePodAdmission(createPodReq(unpackPod), app, podPolicy), 'NO_DIGEST', 'an unpack when every component is there');

  // UPDATE immutability, ephemeralcontainers, resize.
  const built = withApiDefaults(runPod);
  const mutated = structuredClone(built);
  (mutated.spec.containers as any)[0].env.push({ name: 'SECRET', value: 'x' });
  assert.deepEqual(
    decideServicePodAdmission({ ...createPodReq(runPod), operation: 'UPDATE', object: built, oldObject: built }, null, podPolicy),
    { allowed: true, reason: 'UNCHANGED' },
  );
  refusedWith(decideServicePodAdmission({ ...createPodReq(runPod), operation: 'UPDATE', object: mutated, oldObject: built }, null, podPolicy), 'IMMUTABLE_SHAPE', 'update mutates spec');
  refusedWith(decideServicePodAdmission({ ...createPodReq(runPod), operation: 'UPDATE', subResource: 'ephemeralcontainers', object: built, oldObject: built }, null, podPolicy), 'EPHEMERAL_CONTAINER', 'ephemeral container');
  refusedWith(decideServicePodAdmission({ ...createPodReq(runPod), operation: 'UPDATE', subResource: 'resize', object: built, oldObject: built }, null, podPolicy), 'RESIZE', 'resize');
});

test('service exec admission is strictly limited to the manager configure-service call', () => {
  const execPolicy = { services, deploymentId: profile.environmentId, enabled: true };
  const active: ServiceExecRow = { deploymentId: profile.environmentId, state: 'DEPLOYING', podName: serviceRunPodName(ID) };

  const execReq = (over: Partial<PodAdmissionRequest> = {}, opts: Record<string, unknown> = {}): PodAdmissionRequest => ({
    uid: 'exec-uid',
    resource: { group: '', version: 'v1', resource: 'pods' },
    subResource: 'exec',
    operation: 'CONNECT',
    namespace: NS,
    name: serviceRunPodName(ID),
    userInfo: { username: MANAGER },
    object: {
      container: SERVICE_RUN_CONTAINER,
      stdin: true,
      stdout: true,
      stderr: true,
      tty: false,
      command: [...SERVICE_CONFIGURE_COMMAND],
      ...opts,
    } as any,
    ...over,
  });

  // Admitted: exact configure-service call and strictly validated service-logs calls on DEPLOYING and RUNNING service run Pods.
  assert.deepEqual(decideServiceExecAdmission(execReq(), active, execPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServiceExecAdmission(execReq(), { ...active, state: 'RUNNING' }, execPolicy), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(
    decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--tail', '100', '--limit', '65536'] }), { ...active, state: 'RUNNING' }, execPolicy),
    { allowed: true, reason: 'AUTHORIZED' },
  );
  assert.deepEqual(
    decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--offset', '0'] }), active, execPolicy),
    { allowed: true, reason: 'AUTHORIZED' },
  );
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: true, command: ['/.orbit/init', 'ctl', 'service-logs', '--tail', '10'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'service-logs with stdin=true');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--tail', '10', '--offset', '0'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'service-logs duplicate modes');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--bad', '1'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'service-logs unknown flag');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--limit', '99999999'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'service-logs oversized limit');
  // The health read: exactly `ctl status`, without stdin.
  const status = ['/.orbit/init', 'ctl', 'status'];
  assert.deepEqual(decideServiceExecAdmission(execReq({}, { stdin: false, command: status }), { ...active, state: 'RUNNING' }, execPolicy), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: true, command: status }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'status with stdin=true');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false, command: [...status, 'x'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'extra arg on status');
  assert.deepEqual(decideServiceExecAdmission(execReq({ userInfo: { username: 'kubernetes-admin' } }), active, execPolicy), { allowed: true, reason: 'NOT_MANAGED' });

  const named = decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', '--component', 'db', '--tail', '10', '--limit', '1024'] }), active, execPolicy);
  assert.deepEqual(named, { allowed: true, reason: 'AUTHORIZED' });
  for (const command of [['--component', '../web'], ['--component'], ['--tail', '1', '--component', 'db'], ['--component', 'db', '--component', 'web']]) {
    refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false, command: ['/.orbit/init', 'ctl', 'service-logs', ...command] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', command.join(' '));
  }

  const sandboxFill = (over: Partial<ServiceFill> = {}) => oneComponent({
    sourceKind: 'SANDBOX', previousRootDir: `releases/${OTHER_ID}`, folders: [{ name: 'uploads', path: '/app/uploads', component: 'web' }], ...over,
  });
  const volume = sandboxFill();
  const fill = volume.next!;
  const copy = { ...active, podName: serviceCopyPodName(ID), volume };
  const importReq = (command: string[]) => execReq({ name: copy.podName }, { command, container: SERVICE_COPY_CONTAINER });
  const copyRequest = importReq(serviceImportCommand(fill));
  assert.deepEqual(serviceImportCommand(fill), [
    '/.orbit/init', 'import-release', '--root', `releases/${ID}`, '--previous-root', `releases/${OTHER_ID}`, '--folder', 'uploads=/app/uploads',
  ]);
  assert.deepEqual(decideServiceExecAdmission(importReq(serviceImportCommand(fill, true)), copy, execPolicy), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(decideServiceExecAdmission(importReq(serviceImportCommand(fill, true)), { ...copy, volume: sandboxFill({ previousRootDir: null }) }, execPolicy), 'SERVICE_EXEC_REFUSED', 'no previous release to drop');
  refusedWith(decideServiceExecAdmission(importReq(serviceImportCommand({ ...fill, folders: [] })), copy, execPolicy), 'SERVICE_EXEC_REFUSED', 'a folder left out');
  refusedWith(decideServiceExecAdmission(importReq(serviceImportCommand({ ...fill, rootDir: 'rootfs' })), copy, execPolicy), 'SERVICE_EXEC_REFUSED', 'another release');
  refusedWith(decideServiceExecAdmission(copyRequest, { ...copy, volume: undefined }, execPolicy), 'SERVICE_EXEC_REFUSED', 'no volume read');
  assert.deepEqual(decideServiceExecAdmission(copyRequest, copy, execPolicy), { allowed: true, reason: 'AUTHORIZED' });
  refusedWith(decideServiceExecAdmission(copyRequest, { ...copy, state: 'RUNNING' }, execPolicy), 'SERVICE_EXEC_REFUSED', 'copier outside deployment');
  refusedWith(decideServiceExecAdmission(copyRequest, { ...copy, volume: sandboxFill({ sourceKind: 'IMAGE' }) }, execPolicy), 'SERVICE_EXEC_REFUSED', 'copier for an image source');
  refusedWith(decideServiceExecAdmission(execReq({ name: copy.podName }), copy, execPolicy), 'SERVICE_EXEC_REFUSED', 'configure-service on copier');

  // Sandbox manager cannot exec into orbit-cloud-services either.
  refusedWith(
    decidePodExecAdmission(execReq({ userInfo: { username: sandbox.context.username } }), sandbox),
    'EXEC_OUTSIDE_SANDBOXES',
    'sandbox manager into services namespace',
  );

  // Refused: every other command, extra args (e.g. secrets on argv), TTY, stdin=false, wrong subresource, wrong Pod, wrong namespace, inactive state.
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'configure-service', '--secret=leak'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'extra arg on configure-service');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/bin/sh'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'shell exec');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'run', '--', 'env'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'ctl run');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'tar-out', '/'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'ctl tar-out');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'tar-in', '/'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'ctl tar-in');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'attach', 'abc'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'ctl attach');
  refusedWith(decideServiceExecAdmission(execReq({}, { command: ['/.orbit/init', 'ctl', 'expose', '8080'] }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'ctl expose');
  refusedWith(decideServiceExecAdmission(execReq({}, { tty: true }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'tty=true');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdin: false }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'stdin=false');
  refusedWith(decideServiceExecAdmission(execReq({}, { stdout: false }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'stdout=false');
  refusedWith(decideServiceExecAdmission(execReq({}, { stderr: false }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'stderr=false');
  refusedWith(decideServiceExecAdmission(execReq({}, { container: 'other' }), active, execPolicy), 'SERVICE_EXEC_REFUSED', 'wrong container');
  refusedWith(decideServiceExecAdmission(execReq({ subResource: 'attach' }), active, execPolicy), 'UNEXPECTED_OPERATION', 'pods/attach');
  refusedWith(decideServiceExecAdmission(execReq({ subResource: 'portforward' }), active, execPolicy), 'UNEXPECTED_OPERATION', 'pods/portforward');
  refusedWith(decideServiceExecAdmission(execReq({ namespace: sandbox.context.namespace }), active, execPolicy), 'EXEC_OUTSIDE_SERVICES', 'exec in sandbox namespace');
  refusedWith(decideServiceExecAdmission(execReq({ namespace: profile.kubernetes.namespace }), active, execPolicy), 'EXEC_OUTSIDE_SERVICES', 'exec in runner namespace');
  refusedWith(decideServiceExecAdmission(execReq({ name: serviceUnpackPodName(ID) }), active, execPolicy), 'NOT_A_SERVICE_RUN_POD', 'exec into unpack Pod');
  refusedWith(decideServiceExecAdmission(execReq(), { ...active, state: 'STOPPED' }, execPolicy), 'SERVICE_EXEC_REFUSED', 'stopped service');
  refusedWith(decideServiceExecAdmission(execReq(), { ...active, state: 'AWAITING_SECRETS' }, execPolicy), 'SERVICE_EXEC_REFUSED', 'awaiting secrets');
  refusedWith(decideServiceExecAdmission(execReq(), null, execPolicy), 'SERVICE_EXEC_REFUSED', 'no service row');
  refusedWith(decideServiceExecAdmission(execReq(), active, { ...execPolicy, enabled: false }), 'SERVICES_OFF', 'switch off');
  refusedWith(decideServiceExecAdmission(execReq(), active, { ...execPolicy, services: undefined }), 'NO_SERVICES', 'no services profile');
});

test('service NetworkPolicy admission admits only backed expose-<serviceId> and protects sandbox-egress', () => {
  const peer = { namespace: NS, deploymentId: profile.environmentId, serviceId: ID, runPodUid: POD_UID, edgeNamespace: EDGE };
  const built = buildServiceExposePolicy(peer);
  const rules = { namespace: NS, managerUsername: MANAGER, deploymentId: profile.environmentId, edgeNamespace: EDGE as string | null, on: true };
  const live: ServiceExposePolicyRow = { deploymentId: profile.environmentId, state: 'RUNNING', accountServices: true, routes: 1 };

  const req = (operation: string, policy: NetworkPolicy | null, over: Partial<PolicyAdmissionRequest> = {}): PolicyAdmissionRequest => ({
    uid: 'netpol-uid',
    resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
    operation,
    namespace: NS,
    name: policy?.metadata.name,
    userInfo: { username: MANAGER },
    object: operation === 'DELETE' ? null : policy,
    oldObject: operation === 'CREATE' ? null : policy,
    ...over,
  } as PolicyAdmissionRequest);

  assert.equal(serviceOfExposePolicy(`expose-${ID}`), ID);
  assert.equal(serviceOfExposePolicy('sandbox-egress'), null);
  assert.deepEqual(decideServiceExposePolicyAdmission(req('CREATE', built), live, rules), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServiceExposePolicyAdmission(req('CREATE', built), { ...live, state: 'DEPLOYING' }, rules), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideServiceExposePolicyAdmission(req('DELETE', built), null, rules), { allowed: true, reason: 'AUTHORIZED' });

  refusedWith(decideServiceExposePolicyAdmission(req('UPDATE', built), live, rules), 'UNEXPECTED_OPERATION', 'update expose policy');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built), null, rules), 'NO_ACTIVE_SERVICE', 'no service row');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built), { ...live, state: 'STOPPED' }, rules), 'NO_ACTIVE_SERVICE', 'stopped service');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built), { ...live, routes: 0 }, rules), 'NO_LIVE_SERVICE_ROUTE', 'no route');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built), { ...live, accountServices: false }, rules), 'SERVICES_OFF', 'account servicesEnabled off');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built), live, { ...rules, on: false }), 'SERVICES_OFF', 'switch off');
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', built, { namespace: sandbox.context.namespace }), live, rules), 'NOT_THE_SERVICES_NAMESPACE', 'wrong namespace');

  const forgedPort = structuredClone(built);
  forgedPort.spec.ingress![0].ports![0].port = 8080;
  refusedWith(decideServiceExposePolicyAdmission(req('CREATE', forgedPort), live, rules), 'NOT_THE_EXPOSE_POLICY', 'forged port');

  const egress = json(`${SERVICES_DIR}/network-policy.template.json`) as NetworkPolicy;
  assert.equal(egress.metadata.name, 'sandbox-egress');
  for (const op of ['CREATE', 'UPDATE', 'DELETE']) {
    refusedWith(decideServiceExposePolicyAdmission(req(op, egress), live, rules), 'NOT_AN_EXPOSE_POLICY', `sandbox-egress ${op}`);
  }
});

test('deploy/managed-runner/services kit and edge egress policy match the security contract and O3 ruling', () => {
  // 1. Namespace.
  const ns = json(`${SERVICES_DIR}/namespace.json`);
  assert.equal(ns.metadata.name, NS);

  // 2. ResourceQuota service-budget.
  const quota = json(`${SERVICES_DIR}/resource-quota.template.json`);
  assert.equal(quota.metadata.name, 'service-budget');
  assert.equal(quota.metadata.namespace, NS);
  for (const key of ['requests.cpu', 'requests.memory', 'limits.memory', 'requests.ephemeral-storage', 'limits.ephemeral-storage', 'requests.storage', 'pods', 'persistentvolumeclaims']) {
    assert.match(quota.spec.hard[key], /^__QUOTA_[A-Z_]+__$/, key);
  }
  assert.equal(quota.spec.hard['limits.cpu'], undefined, 'Burstable Pods carry 2x CPU limit');
  assert.match(quota.metadata.annotations['orbit.dev/totals'], /requests\.cpu 2, requests\.memory 12Gi, limits\.memory 12Gi, pods 16, persistentvolumeclaims 32, requests\.storage 128Gi/);

  // 3. RBAC: dedicated ServiceAccount, Role scoped to orbit-cloud-services, no secrets or resourcequotas.
  const rbac = json(`${SERVICES_DIR}/manager-rbac.json`).items as any[];
  assert.deepEqual(rbac.map((i) => i.kind).sort(), ['ClusterRole', 'ClusterRoleBinding', 'Role', 'RoleBinding', 'ServiceAccount']);
  const sa = rbac.find((i) => i.kind === 'ServiceAccount');
  assert.equal(`system:serviceaccount:${sa.metadata.namespace}:${sa.metadata.name}`, MANAGER);
  assert.equal(sa.automountServiceAccountToken, false);
  const role = rbac.find((i) => i.kind === 'Role');
  assert.equal(role.metadata.namespace, NS);
  const allRules = rbac.flatMap((i) => (i.rules ?? []) as Array<{ resources: string[]; verbs: string[] }>);
  assert.ok(!allRules.some((r) => r.resources.some((res) => /secret|quota/i.test(res))), 'no RBAC on secrets or resourcequotas');
  const clusterRole = rbac.find((i) => i.kind === 'ClusterRole');
  for (const rule of clusterRole.rules) {
    assert.ok(rule.verbs.every((v: string) => ['get', 'list'].includes(v)), 'ClusterRole is read-only');
    assert.ok(!rule.resources.some((r: string) => r.startsWith('pods')), 'no cluster-wide Pod or exec access');
  }

  // 4. Copy of sandbox-egress: identical spec to orbit-cloud-sandboxes/sandbox-egress.
  const sandboxEgress = json('deploy/managed-runner/sandbox/network-policy.template.json');
  const serviceEgress = json(`${SERVICES_DIR}/network-policy.template.json`);
  assert.equal(serviceEgress.metadata.name, 'sandbox-egress');
  assert.equal(serviceEgress.metadata.namespace, NS);
  assert.deepEqual(serviceEgress.spec, sandboxEgress.spec, 'service sandbox-egress spec matches sandbox-egress byte-for-byte');

  // 5. Three fail-closed admission webhooks pointing at /api/managed-runner/admission.
  const podHook = json(`${SERVICES_DIR}/pod-admission-webhook.template.json`).webhooks[0];
  assert.equal(podHook.failurePolicy, 'Fail');
  assert.deepEqual(podHook.namespaceSelector, { matchLabels: { 'kubernetes.io/metadata.name': NS } });
  assert.equal(podHook.clientConfig.url, 'https://__ORBIT_HOST__/api/managed-runner/admission');

  const execHook = json(`${SERVICES_DIR}/exec-admission-webhook.template.json`).webhooks[0];
  assert.equal(execHook.failurePolicy, 'Fail');
  assert.equal(execHook.namespaceSelector, undefined, 'reviews every namespace so manager cannot exec outside services');
  assert.deepEqual(execHook.rules[0].resources, ['pods/exec', 'pods/attach', 'pods/portforward']);
  assert.deepEqual(execHook.matchConditions, [{ name: 'service-manager-only', expression: "request.userInfo.username == '__SERVICE_MANAGER_USERNAME__'" }]);

  const polHook = json(`${SERVICES_DIR}/policy-admission-webhook.template.json`).webhooks[0];
  assert.equal(polHook.failurePolicy, 'Fail');
  assert.deepEqual(polHook.rules[0].resources, ['networkpolicies']);
  assert.deepEqual(polHook.matchConditions, [{ name: 'service-manager-only', expression: "request.userInfo.username == '__SERVICE_MANAGER_USERNAME__'" }]);

  // 6. Preview edge egress policy extended to orbit-cloud-services on TCP 7421 only.
  const edgeNetpol = json('deploy/managed-runner/preview/network-policy.template.json');
  assert.equal(edgeNetpol.spec.egress.length, 1);
  assert.deepEqual(edgeNetpol.spec.egress[0].ports, [{ protocol: 'TCP', port: 7421 }]);
  assert.deepEqual(edgeNetpol.spec.egress[0].to, [
    {
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'orbit-cloud-sandboxes' } },
      podSelector: { matchLabels: { 'orbit.dev/sandbox-pod': 'run' } },
    },
    {
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': NS } },
      podSelector: { matchLabels: { 'orbit.dev/sandbox-pod': 'run' } },
    },
  ]);
});

test('ManagedRunnerAdmissionController routes service Pods, exec, and NetworkPolicies and fails closed without profile.services', async () => {
  const activeService = {
    ...serviceRow('RUNNING'),
    folders: [],
    podName: serviceRunPodName(ID),
    account: { preferences: {} },
    _count: { routes: 1 },
  };
  const fakePrisma = {
    managedService: {
      findUnique: async ({ where }: any) => (where.id === ID ? activeService : null),
    },
    managedServiceRelease: { findFirstOrThrow: async () => ({ id: ID, rootDir: `releases/${ID}`, components: null, filesystemReadyAt: new Date(0) }) },
  };
  const runtime = { available: true, profile } as unknown as ManagedRunnerRuntime;
  const controller = new ManagedRunnerAdmissionController(
    fakePrisma as any,
    runtime,
    { enabled: true, problem: null },
    { enabled: true, problem: null },
    { enabled: true, problem: null },
  );
  controller.log = { log() {}, warn() {} };

  const review = (request: unknown) =>
    controller.review({ apiVersion: 'admission.k8s.io/v1', kind: 'AdmissionReview', request: request as Record<string, unknown> });

  // Service Pod CREATE admitted via controller.
  const podRes = await review(createPodReq(buildServiceRunPod(serviceRow('RUNNING'), sandbox)));
  assert.equal(podRes.response.allowed, true);

  // Service exec configure-service admitted; shell refused.
  const execBase = {
    uid: 'ctrl-exec',
    resource: { group: '', version: 'v1', resource: 'pods' },
    subResource: 'exec',
    operation: 'CONNECT',
    namespace: NS,
    name: serviceRunPodName(ID),
    userInfo: { username: MANAGER },
  };
  const execOk = await review({
    ...execBase,
    object: { container: SERVICE_RUN_CONTAINER, stdin: true, stdout: true, stderr: true, tty: false, command: [...SERVICE_CONFIGURE_COMMAND] },
  });
  assert.equal(execOk.response.allowed, true);
  const execBad = await review({
    ...execBase,
    object: { container: SERVICE_RUN_CONTAINER, stdin: true, stdout: true, stderr: true, tty: false, command: ['/bin/sh'] },
  });
  assert.equal(execBad.response.allowed, false);
  assert.match(execBad.response.status?.message ?? '', /SERVICE_EXEC_REFUSED/);

  // Service expose NetworkPolicy admitted; sandbox-egress refused.
  const exposePol = buildServiceExposePolicy({ namespace: NS, deploymentId: profile.environmentId, serviceId: ID, runPodUid: POD_UID, edgeNamespace: EDGE });
  const polOk = await review({
    uid: 'ctrl-pol-ok',
    resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
    operation: 'CREATE',
    namespace: NS,
    name: exposePol.metadata.name,
    userInfo: { username: MANAGER },
    object: exposePol,
  });
  assert.equal(polOk.response.allowed, true);
  const polBad = await review({
    uid: 'ctrl-pol-bad',
    resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
    operation: 'DELETE',
    namespace: NS,
    name: 'sandbox-egress',
    userInfo: { username: MANAGER },
    oldObject: json(`${SERVICES_DIR}/network-policy.template.json`),
  });
  assert.equal(polBad.response.allowed, false);
  assert.match(polBad.response.status?.message ?? '', /NOT_AN_EXPOSE_POLICY/);

  // Without profile.services, any Pod in orbit-cloud-services fails closed with NO_SERVICES.
  const noSvcProfile = testManagedRunnerProfile({ sandbox: true });
  const closedController = new ManagedRunnerAdmissionController(
    fakePrisma as any,
    { available: true, profile: noSvcProfile } as unknown as ManagedRunnerRuntime,
    { enabled: true, problem: null },
    { enabled: true, problem: null },
    { enabled: true, problem: null },
  );
  closedController.log = { log() {}, warn() {} };
  const closedRes = await closedController.review({
    apiVersion: 'admission.k8s.io/v1',
    kind: 'AdmissionReview',
    request: createPodReq(buildServiceRunPod(serviceRow('RUNNING'), sandbox)) as unknown as Record<string, unknown>,
  });
  assert.equal(closedRes.response.allowed, false);
  assert.match(closedRes.response.status?.message ?? '', /NO_SERVICES/);
});

test('a backup Pod is admitted only on the volume its job names, and execs only the backup command', () => {
  const clone = serviceBackupPvcName(ID, 3);
  const row = (over: Partial<ServiceAdmissionRow> = {}) => serviceRow('RUNNING', { backupPodClaim: clone, backupPodWrites: false, ...over });
  const pod = (backupPodClaim = clone, backupPodWrites = false) =>
    withApiDefaults(buildServiceBackupPod({ id: ID, deploymentId: profile.environmentId, backupPodClaim, backupPodWrites }, sandbox, NS));
  const decide = (object: Pod, on = row()) => decideServicePodAdmission({
    uid: 'backup', operation: 'CREATE', namespace: NS, resource: { group: '', version: 'v1', resource: 'pods' },
    name: serviceBackupPodName(ID), userInfo: { username: MANAGER }, object,
  }, on, podPolicy);

  const admitted = { allowed: true, reason: 'AUTHORIZED' };
  assert.deepEqual(decide(pod()), admitted);
  // Beside an app that is down as well, and with no compute reserved for the app.
  assert.deepEqual(decide(pod(), { ...row(), state: 'STOPPED', reservedPods: 0 }), admitted);
  assert.deepEqual(decide(pod(clone, true), row({ backupPodWrites: true })), admitted);
  assert.deepEqual(decide(pod(servicePvcName(ID)), row({ backupPodClaim: servicePvcName(ID) })), admitted);

  refusedWith(decide(pod(), row({ backupPodClaim: null })), 'NOT_EXPECTED_NOW', 'no job');
  refusedWith(decide(pod(), { ...row(), state: 'DELETED' }), 'NOT_EXPECTED_NOW', 'a deleted app');
  refusedWith(decide(pod(serviceBackupPvcName(ID, 4))), 'NOT_THE_SERVICE_SHAPE', 'another volume of the app');
  refusedWith(decide(pod(clone, true)), 'NOT_THE_SERVICE_SHAPE', 'writes to a volume it may only read');
  refusedWith(decide(pod(servicePvcName(ID), true), row({ backupPodClaim: servicePvcName(ID), backupPodWrites: true })), 'NOT_THE_VOLUME', 'writes to the app’s own volume');
  refusedWith(decide(pod(servicePvcName(OTHER_ID)), row({ backupPodClaim: servicePvcName(OTHER_ID) })), 'NOT_THE_VOLUME', 'another app’s volume');
  const withEnv = pod();
  (withEnv.spec.containers as Record<string, unknown>[])[0].env = [{ name: 'AWS_SECRET_ACCESS_KEY', value: 'x' }];
  refusedWith(decide(withEnv), 'NOT_THE_SERVICE_SHAPE', 'a key in the Pod');

  const execRow = { deploymentId: profile.environmentId, state: 'STOPPED' as const, podName: null, backupPodClaim: clone };
  const exec = (over: Record<string, unknown> = {}, on: ServiceExecRow = execRow) => decideServiceExecAdmission({
    uid: 'exec', operation: 'CONNECT', subResource: 'exec', namespace: NS, name: serviceBackupPodName(ID), userInfo: { username: MANAGER },
    object: { container: SERVICE_COPY_CONTAINER, stdin: true, stdout: true, stderr: true, tty: false, command: [...SERVICE_BACKUP_COMMAND], ...over } as unknown as Pod,
  }, on, { services, deploymentId: profile.environmentId, enabled: true });
  assert.deepEqual(exec(), admitted);
  refusedWith(exec({}, { ...execRow, backupPodClaim: null }), 'SERVICE_EXEC_REFUSED', 'no job');
  // The database's log is collected in the run Pod, with the job on stdin and nothing beside it.
  const runRow: ServiceExecRow = { ...execRow, state: 'RUNNING', podName: serviceRunPodName(ID), backupPodClaim: null };
  const collect = (over: Record<string, unknown> = {}, on: ServiceExecRow = runRow, name = serviceRunPodName(ID)) => decideServiceExecAdmission({
    uid: 'exec', operation: 'CONNECT', subResource: 'exec', namespace: NS, name, userInfo: { username: MANAGER },
    object: { container: SERVICE_RUN_CONTAINER, stdin: true, stdout: true, stderr: true, tty: false, command: [...SERVICE_LOG_COLLECT_COMMAND], ...over } as unknown as Pod,
  }, on, { services, deploymentId: profile.environmentId, enabled: true });
  assert.deepEqual(collect(), admitted);
  for (const over of [{ command: [...SERVICE_LOG_COLLECT_COMMAND, 'x'] }, { command: [...SERVICE_BACKUP_COMMAND] }, { tty: true }, { stdin: false }]) {
    refusedWith(collect(over), 'SERVICE_EXEC_REFUSED', JSON.stringify(over));
  }
  refusedWith(collect({}, { ...runRow, state: 'STOPPED' }), 'SERVICE_EXEC_REFUSED', 'a stopped app');
  refusedWith(collect({ container: SERVICE_COPY_CONTAINER }, execRow, serviceBackupPodName(ID)), 'SERVICE_EXEC_REFUSED', 'the backup Pod');
  for (const over of [{ command: ['/.orbit/restic', 'forget'] }, { command: [...SERVICE_BACKUP_COMMAND, 'x'] }, { tty: true }, { stdin: false }]) {
    refusedWith(exec(over), 'SERVICE_EXEC_REFUSED', JSON.stringify(over));
  }
});
