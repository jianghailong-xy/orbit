/**
 * Windows readiness (docs/windows-sandbox-design.md §5): per deployment and profile, refused in the design's order, and
 * isolated both ways from Linux gVisor readiness and from Android: a broken Windows configuration, Node, canary or
 * breach refuses only Windows creates, and neither Linux nor Android readiness ever
 * authorizes or refuses Windows. KVM canaries of the two kinds run one at a time.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException } from '@nestjs/common';
import type { PrismaClient } from '@prisma/client';

import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testAndroidProfile } from '../test-support/android-sandbox-profile.fixture';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import { testWindowsProfile } from '../test-support/windows-sandbox-profile.fixture';
import { KubeApiError, type Pod } from './kube-client';
import { buildWindowsCanaryPod } from './managed-sandbox-pods';
import { SandboxLifecycle } from './sandbox-lifecycle';
import { SandboxReadiness, type WindowsCanaryPodBuilder } from './sandbox-readiness';

type Where = { kind: string; windowsProfile?: string };

function world(options: { builder?: boolean } = {}) {
  const profile = testManagedRunnerProfile({ sandbox: true });
  const sandbox = profile.sandbox!;
  const windows = testWindowsProfile();
  const kube = new FakeKubeCluster(sandbox.context.namespace).sandboxClient();
  const node = { capacity: '2', ready: 'True', arch: 'amd64' };
  kube.getNode = async name => ({
    metadata: { name, labels: { 'kubernetes.io/hostname': name, 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': node.arch } },
    status: { conditions: [{ type: 'Ready', status: node.ready }], allocatable: { [windows.kvmResourceName]: node.capacity } },
  });
  const pods: Pod[] = [];
  const failing = new Set<string>();
  let live = 0;
  let mostLive = 0;
  const owned: boolean[] = [];
  let gate: SandboxReadiness | undefined;
  kube.pods.create = async pod => {
    pods.push(pod);
    live += 1;
    mostLive = Math.max(mostLive, live);
    return pod;
  };
  kube.pods.get = async name => {
    const pod = pods.find(p => p.metadata.name === name)!;
    owned.push(gate?.ownsCanary(name) ?? false);
    const label = pod.metadata.labels?.['orbit.dev/windows-profile'] ?? pod.metadata.labels?.['orbit.dev/android-profile'];
    return { ...pod, status: { phase: failing.has(label!) ? 'Failed' : 'Succeeded' } };
  };
  kube.pods.delete = async () => { live -= 1; };
  const queried: Where[] = [];
  const breaches: Where[] = [];
  const db = { managedSandbox: { findFirst: async ({ where }: { where: Where }) => {
    queried.push({ kind: where.kind, ...(where.windowsProfile && { windowsProfile: where.windowsProfile }) });
    return breaches.some(b => b.kind === where.kind && (b.windowsProfile === undefined || b.windowsProfile === where.windowsProfile))
      ? { id: 'remote', networkBreachAt: new Date() } : null;
  } } } as unknown as PrismaClient;
  const builder: WindowsCanaryPodBuilder = (id, deploymentId, _sandbox, config, name) => ({
    apiVersion: 'v1', kind: 'Pod',
    metadata: { name: `sandbox-windows-canary-${id}`, labels: { 'orbit.dev/deployment': deploymentId, 'orbit.dev/windows-profile': name } },
    spec: { nodeSelector: config.nodeSelector, containers: [{ name: 'vm', image: config.profiles[name].image }] },
  });
  // A clock that moves a second at each read, so that a breach and the canary after it never share an instant.
  let clock = Date.parse('2026-12-09T00:00:00Z');
  const now = () => new Date(clock += 1000);
  const readiness = () => {
    gate = new SandboxReadiness(db, kube, sandbox, 'deployment', { now, log: { log() {}, warn() {}, error() {} }, ...(options.builder !== false && { windowsCanaryPod: builder }) });
    return gate;
  };
  const create = async (gateOf: SandboxReadiness, request: { kind: 'WINDOWS' | 'ANDROID'; profile?: string; imageRef?: string; cpuMillis?: number }) => {
    const lifecycle = new SandboxLifecycle(db, kube, profile, { resolve: async () => assert.fail('Unexpected Linux image resolution') }, { readiness: gateOf });
    return lifecycle.create({ accountId: 'owner', runsForSessionId: null, createdByRunnerId: null, createdBySessionId: null, ...request });
  };
  return { profile, sandbox, windows, kube, node, pods, failing, queried, breaches, readiness, create, owned, mostLive: () => mostLive };
}

async function refused(promise: Promise<unknown>, status: number, code: string, message?: RegExp): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof HttpException, String(error));
    assert.equal(error.getStatus(), status);
    const body = error.getResponse() as { code: string; message: string };
    assert.equal(body.code, code, body.message);
    if (message) assert.match(body.message, message);
    return true;
  });
}

test('a Windows create is refused in the design order by the Windows gate alone', async () => {
  const w = world();
  await refused(w.create(w.readiness(), { kind: 'WINDOWS' }), 403, 'WINDOWS_SANDBOX_DISABLED', /turned off on this deployment/);
  w.sandbox.windows = { enabled: false };
  await refused(w.create(w.readiness(), { kind: 'WINDOWS', profile: 'win11-dev' }), 403, 'WINDOWS_SANDBOX_DISABLED');
  w.sandbox.windows = { enabled: false, error: 'sandbox.windows.kvmGid: must be a positive integer' };
  await refused(w.create(w.readiness(), { kind: 'WINDOWS' }), 503, 'WINDOWS_PROFILE_INVALID', /^Windows sandboxes are misconfigured: sandbox\.windows\.kvmGid: must be a positive integer\.$/);
  await refused(w.create(w.readiness(), { kind: 'WINDOWS', profile: 'win2022-dev' }), 400, 'WINDOWS_PROFILE_UNKNOWN', /^The Windows profile is win11-dev\.$/);
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  for (const profile of ['api36-phone', 'WIN11-DEV', 'win2025-dev', '']) await refused(w.create(gate, { kind: 'WINDOWS', profile }), 400, 'WINDOWS_PROFILE_UNKNOWN');
  await refused(w.create(gate, { kind: 'WINDOWS', imageRef: 'registry.example/win@sha256:' + 'd'.repeat(64) }), 400, 'WINDOWS_PROFILE_FIXED');
  await refused(w.create(gate, { kind: 'WINDOWS', cpuMillis: 8000 }), 400, 'WINDOWS_SIZE_UNKNOWN');
  // The Node has not been read yet, then it is NotReady, of another architecture, or has no KVM to allocate.
  await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_KVM_UNAVAILABLE');
  for (const [field, value] of [['ready', 'False'], ['arch', 'arm64'], ['capacity', '0']] as const) {
    const before = { ...w.node };
    w.node[field] = value;
    await gate.refreshWindows();
    await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_KVM_UNAVAILABLE', /No KVM node is available for Windows sandboxes/);
    Object.assign(w.node, before);
  }
  assert.equal(w.pods.length, 0, 'no canary runs without KVM');
  // A Windows profile on an Android create is that kind's unknown profile.
  w.sandbox.android = testAndroidProfile();
  await refused(w.create(w.readiness(), { kind: 'ANDROID', profile: 'win11-dev' }), 400, 'ANDROID_PROFILE_UNKNOWN');
});

test('the Windows canary is the size a create gets by default: 4 cores, or 2 from an image without them', () => {
  const w = world();
  const cpuOf = (cores: Array<2 | 4>) => {
    const config = { ...w.windows, profiles: { 'win11-dev': { ...w.windows.profiles['win11-dev'], cores } } };
    const pod = buildWindowsCanaryPod('0190a3b2-0000-7000-8000-0000000000ca', 'deployment', { ...w.sandbox, windows: config }, config, 'win11-dev');
    return (pod.spec.containers as Array<{ resources: { limits: { cpu: string } } }>)[0].resources.limits.cpu;
  };
  assert.deepEqual([cpuOf([2, 4]), cpuOf([2])], ['8', '4']);
});

test('a server that cannot build the Windows canary keeps Windows unproven and runs none', async () => {
  const w = world({ builder: false });
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  await gate.refreshWindows();
  assert.equal(w.pods.length, 0);
  await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_READINESS_UNPROVEN', /win11-dev: this server cannot run the Windows canary/);
});

test('the Windows profile is proven, failed and breached on its own, apart from Linux and Android', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  w.failing.add('win11-dev');
  const gate = w.readiness();
  await gate.refreshWindows();
  assert.deepEqual(w.pods.map(p => p.metadata.labels?.['orbit.dev/windows-profile']), ['win11-dev'], 'one canary, for the one profile');
  assert.ok(w.owned.every(Boolean), 'the sweep sees each running canary as this process\'s');
  assert.ok(!gate.ownsCanary(w.pods[0].metadata.name), 'and not once it has ended');
  await refused(w.create(gate, { kind: 'WINDOWS', profile: 'win11-dev' }), 503, 'WINDOWS_READINESS_UNPROVEN', /^Windows sandboxes are not proven safe right now: win11-dev: /);
  await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_READINESS_UNPROVEN', /win11-dev: /);
  w.failing.clear();
  await gate.refreshWindows();
  assert.equal(await gate.windowsRefusal('win11-dev'), null, 'a later canary proves win11-dev');
  assert.equal(await gate.windowsRefusal(), null, 'win11-dev is the default');
  assert.ok(w.queried.every(q => q.kind === 'WINDOWS' && q.windowsProfile === 'win11-dev'), 'only Windows breaches of the profile asked about are read');

  // Linux readiness is unproven here (no RuntimeClass, no canary) and Android is off: neither gates Windows.
  assert.equal((await gate.refusal())?.code, 'SANDBOX_RUNTIME_MISSING');
  assert.equal((await gate.androidRefusal())?.code, 'ANDROID_SANDBOX_DISABLED');
  assert.equal(await gate.windowsRefusal('win11-dev'), null);

  // Linux passes its own checks and canary, and is ready.
  w.kube.runtimeClassExists = w.kube.storageClassExists = async () => true;
  await gate.checkClasses();
  await gate.startCanary();
  assert.equal(await gate.refusal(), null);

  // A breach on a Windows machine leaves Linux alone.
  gate.windowsBreached('win11-dev', 'machine', ['10.0.2.2:445']);
  assert.equal((await gate.windowsRefusal('win11-dev'))?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.equal(await gate.refusal(), null);
  await gate.refreshWindows();
  assert.equal(await gate.windowsRefusal('win11-dev'), null, 'the breached profile\'s canary is due and passes');
  // A breach another apiserver recorded on a Windows row.
  w.breaches.push({ kind: 'WINDOWS', windowsProfile: 'win11-dev' });
  assert.equal((await gate.windowsRefusal('win11-dev'))?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.equal(await gate.refusal(), null, 'a Windows breach is not a Linux one');
  w.breaches.length = 0;
  // A Linux breach is not a Windows one.
  gate.breached('linux', ['10.43.0.1:443']);
  assert.equal((await gate.refusal())?.code, 'SANDBOX_NETWORK_UNPROVEN');
  assert.equal(await gate.windowsRefusal('win11-dev'), null);
});

test('a broken Windows configuration leaves Android ready, and Android breaches leave Windows ready', async () => {
  const w = world();
  w.sandbox.android = testAndroidProfile();
  w.kube.getNode = async name => ({
    metadata: { name, labels: { 'kubernetes.io/hostname': name, 'kubernetes.io/os': 'linux', 'kubernetes.io/arch': 'amd64' } },
    status: { conditions: [{ type: 'Ready', status: 'True' }], allocatable: { 'devices.kubevirt.io/kvm': '2' } },
  });
  w.sandbox.windows = { enabled: false, error: 'sandbox.windows.profiles.win11-dev.tpm: must be true' };
  const broken = w.readiness();
  await broken.refreshAndroid();
  await broken.refreshWindows();
  assert.equal(await broken.androidRefusal(), null);
  assert.equal((await broken.windowsRefusal())?.code, 'WINDOWS_PROFILE_INVALID');

  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  await Promise.all([gate.refreshAndroid(), gate.refreshWindows()]);
  assert.equal(w.mostLive(), 1, 'Android and Windows canaries ran one at a time');
  assert.equal(await gate.androidRefusal(), null);
  assert.equal(await gate.windowsRefusal(), null);
  gate.androidBreached('device', ['10.0.2.2:5037']);
  assert.equal((await gate.androidRefusal())?.code, 'ANDROID_READINESS_UNPROVEN');
  assert.equal(await gate.windowsRefusal('win11-dev'), null);
  // A Windows Node that went away refuses Windows, not Android.
  w.kube.getNode = async () => null;
  await gate.refreshWindows();
  assert.equal((await gate.windowsRefusal())?.code, 'WINDOWS_KVM_UNAVAILABLE');
});

test('a canary Pod that cannot be built fails that profile and never rejects the sweep\'s refresh', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  const gate = new SandboxReadiness({ managedSandbox: { findFirst: async () => null } } as unknown as PrismaClient, w.kube, w.sandbox, 'deployment', {
    log: { log() {}, warn() {}, error() {} },
    windowsCanaryPod: () => { throw new Error('no swtpm in this image'); },
  });
  await gate.refreshWindows();
  const refusal = await gate.windowsRefusal('win11-dev');
  assert.equal(refusal?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.match(refusal!.message, /could not be built: no swtpm in this image/);
});

test('a first Windows canary the quota refuses waits for room: creates may queue, and Linux does not wait', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  w.kube.pods.create = async () => { throw new KubeApiError(403, 'Forbidden', 'exceeded quota'); };
  await gate.refreshWindows();
  assert.equal(gate.windowsWaitingForRoom('win11-dev'), true);
  assert.equal(await gate.windowsRefusal(), null, 'a first capacity wait permits queueing');
  assert.equal(gate.waitingForRoom(), false, 'the Linux canary is not waiting');
  assert.equal(gate.windowsCanaryPending('win11-dev'), true, 'a queue pass runs the waiting canary first');
  await gate.refreshWindows();
});

test('a stopping apiserver deletes the canary Pod it runs and starts no other', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  w.sandbox.android = testAndroidProfile();
  const deleted: string[] = [];
  w.kube.pods.delete = async name => { deleted.push(name); };
  let polled!: () => void;
  const polling = new Promise<void>(resolve => { polled = resolve; });
  w.kube.pods.get = async name => {
    polled();
    return { ...w.pods.find(p => p.metadata.name === name)!, status: { phase: 'Pending' } };
  };
  const gate = w.readiness();
  // Android's canary runs, and Windows' waits its turn behind it, as when a deploy replaces the apiserver.
  const sweeps = [gate.refreshAndroid(), gate.refreshWindows()];
  await polling;
  await gate.stop();
  await Promise.all(sweeps);
  assert.equal(w.pods.length, 1);
  assert.deepEqual(deleted, [w.pods[0].metadata.name]);
  await gate.refreshWindows();
  assert.equal(w.pods.length, 1);
});
