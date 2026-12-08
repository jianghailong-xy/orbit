/**
 * Windows readiness (docs/windows-sandbox-design.md §5): per deployment and profile, refused in the design's order, and
 * isolated both ways from Linux gVisor readiness and from Android: a broken Windows configuration, Node, canary or
 * breach refuses only Windows creates (and only the profile concerned), and neither Linux nor Android readiness ever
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
  await refused(w.create(w.readiness(), { kind: 'WINDOWS', profile: 'win2022-dev' }), 400, 'WINDOWS_PROFILE_UNKNOWN', /win2025-dev and win11-dev/);
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  for (const profile of ['api36-phone', 'WIN11-DEV', '']) await refused(w.create(gate, { kind: 'WINDOWS', profile }), 400, 'WINDOWS_PROFILE_UNKNOWN');
  await refused(w.create(gate, { kind: 'WINDOWS', imageRef: 'registry.example/win@sha256:' + 'd'.repeat(64) }), 400, 'WINDOWS_PROFILE_FIXED');
  await refused(w.create(gate, { kind: 'WINDOWS', cpuMillis: 4000 }), 400, 'WINDOWS_PROFILE_FIXED');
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
  await refused(w.create(w.readiness(), { kind: 'ANDROID', profile: 'win2025-dev' }), 400, 'ANDROID_PROFILE_UNKNOWN');
});

test('a server that cannot build the Windows canary keeps Windows unproven and runs none', async () => {
  const w = world({ builder: false });
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  await gate.refreshWindows();
  assert.equal(w.pods.length, 0);
  await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_READINESS_UNPROVEN', /win2025-dev: this server cannot run the Windows canary/);
});

test('each Windows profile is proven, failed and breached on its own, apart from Linux and Android', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  w.failing.add('win11-dev');
  const gate = w.readiness();
  await gate.refreshWindows();
  assert.deepEqual(w.pods.map(p => p.metadata.labels?.['orbit.dev/windows-profile']), ['win2025-dev', 'win11-dev'], 'one canary per profile');
  assert.ok(w.owned.every(Boolean), 'the sweep sees each running canary as this process\'s');
  assert.ok(!gate.ownsCanary(w.pods[0].metadata.name), 'and not once it has ended');
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);
  assert.equal(await gate.windowsRefusal(), null, 'win2025-dev is the default');
  await refused(w.create(gate, { kind: 'WINDOWS', profile: 'win11-dev' }), 503, 'WINDOWS_READINESS_UNPROVEN', /^Windows sandboxes are not proven safe right now: win11-dev: /);
  // A proven profile passes the gate; the run Pod is W5's, so the create is still refused, after the gate.
  await refused(w.create(gate, { kind: 'WINDOWS' }), 503, 'WINDOWS_READINESS_UNPROVEN', /cannot start a Windows machine yet/);
  assert.deepEqual(w.queried, [{ kind: 'WINDOWS', windowsProfile: 'win2025-dev' }, { kind: 'WINDOWS', windowsProfile: 'win2025-dev' }, { kind: 'WINDOWS', windowsProfile: 'win2025-dev' }],
    'only Windows breaches of the profile asked about are read');

  // Linux readiness is unproven here (no RuntimeClass, no canary) and Android is off: neither gates Windows.
  assert.equal((await gate.refusal())?.code, 'SANDBOX_RUNTIME_MISSING');
  assert.equal((await gate.androidRefusal())?.code, 'ANDROID_SANDBOX_DISABLED');
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);

  // A broken Windows profile does not gate Linux: its checks and canary pass, and it is ready.
  w.kube.runtimeClassExists = w.kube.storageClassExists = async () => true;
  await gate.checkClasses();
  await gate.startCanary();
  assert.equal(await gate.refusal(), null);

  // A breach on a win11-dev machine leaves win2025-dev and Linux alone, and the other way round.
  w.failing.clear();
  await gate.refreshWindows();
  assert.equal(await gate.windowsRefusal('win11-dev'), null, 'a later canary proves win11-dev');
  gate.windowsBreached('win11-dev', 'machine', ['10.0.2.2:445']);
  assert.equal((await gate.windowsRefusal('win11-dev'))?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);
  assert.equal(await gate.refusal(), null);
  await gate.refreshWindows();
  assert.equal(await gate.windowsRefusal('win11-dev'), null, 'the breached profile\'s canary is due and passes');
  // A breach another apiserver recorded on a win2025-dev row.
  w.breaches.push({ kind: 'WINDOWS', windowsProfile: 'win2025-dev' });
  assert.equal((await gate.windowsRefusal('win2025-dev'))?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.equal(await gate.windowsRefusal('win11-dev'), null);
  assert.equal(await gate.refusal(), null, 'a Windows breach is not a Linux one');
  w.breaches.length = 0;
  // A Linux breach is not a Windows one.
  gate.breached('linux', ['10.43.0.1:443']);
  assert.equal((await gate.refusal())?.code, 'SANDBOX_NETWORK_UNPROVEN');
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);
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
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);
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
    windowsCanaryPod: (_id, _deployment, _sandbox, _config, name) => { if (name === 'win11-dev') throw new Error('no swtpm in this image'); return { apiVersion: 'v1', kind: 'Pod', metadata: { name: 'sandbox-windows-canary-x', labels: {} }, spec: {} }; },
  });
  await gate.refreshWindows();
  assert.equal(await gate.windowsRefusal('win2025-dev'), null);
  const refusal = await gate.windowsRefusal('win11-dev');
  assert.equal(refusal?.code, 'WINDOWS_READINESS_UNPROVEN');
  assert.match(refusal!.message, /could not be built: no swtpm in this image/);
});

test('a first Windows canary the quota refuses waits for room: creates may queue, and only that profile waits', async () => {
  const w = world();
  w.sandbox.windows = w.windows;
  const gate = w.readiness();
  w.kube.pods.create = async () => { throw new KubeApiError(403, 'Forbidden', 'exceeded quota'); };
  await gate.refreshWindows();
  assert.equal(gate.windowsWaitingForRoom('win2025-dev'), true);
  assert.equal(gate.windowsWaitingForRoom('win11-dev'), true);
  assert.equal(await gate.windowsRefusal(), null, 'a first capacity wait permits queueing');
  assert.equal(gate.waitingForRoom(), false, 'the Linux canary is not waiting');
  assert.equal(gate.windowsCanaryPending('win2025-dev'), true, 'a queue pass runs the waiting canary first');
  await gate.refreshWindows();
});
