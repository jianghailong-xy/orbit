/**
 * A sandbox preview's policy and its bounds, without a database (sandbox-preview.ts, managed-runner-admission.ts;
 * docs/cloud-services-design.md §2.3, §3.3): the `expose-<id>` policy an expose writes, the admission webhook's
 * decision on it, which routes are open, and the preview kit's Pod labels held to what the policy lets in. The routes,
 * the wake, the sweep and the webhook against a real database are sandbox-preview.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';

import { PREVIEW_MOUNT_V1, PREVIEW_MOUNT_WAIT_MS } from '@orbit/shared';
import type { ManagedSandboxRoute } from '@prisma/client';

import type { NetworkPolicy } from './kube-client';
import { decideExposePolicyAdmission, type ExposePolicyRow } from './managed-runner-admission';
import { SANDBOX_NAMESPACE } from './managed-runner-profile';
import type { PolicyAdmissionRequest } from './sandbox-mount-direct';
import {
  accountPreviewsEnabled,
  buildExposePolicy,
  previewHost,
  previewIsFailed,
  previewStartArgv,
  previewView,
  type PreviewSandboxContext,
  sandboxOfExposePolicy,
} from './sandbox-preview';

const REPO = path.resolve(__dirname, '../../../..');
const json = (relative: string) => JSON.parse(readFileSync(path.join(REPO, relative), 'utf8'));
const SANDBOX = '0196a3c4-1b2d-7e3f-8a4b-5c6d7e8f9a0b';
const OTHER_SANDBOX = '0196a3c4-1b2d-7e3f-8a4b-000000000000';
const POD_UID = '6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DEPLOYMENT = 'sbx-test';
const MANAGER = 'system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager';
const EDGE = 'orbit-cloud-ingress';

const peer = { namespace: SANDBOX_NAMESPACE, deploymentId: DEPLOYMENT, sandboxId: SANDBOX, runPodUid: POD_UID, edgeNamespace: EDGE };
const policyOf = (over: Partial<typeof peer> = {}) => buildExposePolicy({ ...peer, ...over });
const rules = { namespace: SANDBOX_NAMESPACE, managerUsername: MANAGER, deploymentId: DEPLOYMENT, edgeNamespace: EDGE as string | null, on: true };
const live: ExposePolicyRow = { deploymentId: DEPLOYMENT, kind: 'LINUX', state: 'RUNNING', accountPreviews: true, routes: 1 };

function request(operation: string, policy: NetworkPolicy | null, over: Partial<PolicyAdmissionRequest> = {}): PolicyAdmissionRequest {
  return {
    uid: 'review-uid',
    resource: { group: 'networking.k8s.io', version: 'v1', resource: 'networkpolicies' },
    operation,
    namespace: SANDBOX_NAMESPACE,
    name: policy?.metadata.name,
    userInfo: { username: MANAGER },
    object: operation === 'DELETE' ? null : policy,
    oldObject: operation === 'CREATE' ? null : policy,
    ...over,
  } as PolicyAdmissionRequest;
}

const refusedWith = (decision: ReturnType<typeof decideExposePolicyAdmission>, code: string, label: string) => {
  assert.equal(decision.allowed, false, `${label}: admitted`);
  assert.equal((decision as { code: string }).code, code, `${label}: ${JSON.stringify(decision)}`);
};

test("the expose policy: the run Pod's TCP 7421, from the edge's Pods and nothing else, and no word on egress", () => {
  assert.deepEqual(policyOf(), {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: {
      name: `expose-${SANDBOX}`,
      namespace: 'orbit-cloud-sandboxes',
      labels: { 'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': DEPLOYMENT, 'orbit.dev/sandbox': SANDBOX },
      ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: `sandbox-${SANDBOX}-run`, uid: POD_UID }],
    },
    spec: {
      podSelector: { matchLabels: { 'orbit.dev/sandbox': SANDBOX, 'orbit.dev/sandbox-pod': 'run' } },
      policyTypes: ['Ingress'],
      ingress: [{
        from: [{
          namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': EDGE } },
          podSelector: { matchLabels: { 'app.kubernetes.io/name': 'orbit-preview-edge', 'orbit.dev/preview-edge': 'true' } },
        }],
        ports: [{ protocol: 'TCP', port: 7421 }],
      }],
    },
  });
  for (const name of ['sandbox-egress', 'expose-', `expose-${SANDBOX.toUpperCase()}`, `expose-${SANDBOX}x`, `x-expose-${SANDBOX}`, `mount-peer-${SANDBOX}`, undefined]) {
    assert.equal(sandboxOfExposePolicy(name), null, String(name));
  }
  assert.equal(sandboxOfExposePolicy(`expose-${SANDBOX}`), SANDBOX);
});

test("the policy's peer is the preview kit's edge, and the edge may dial only what the policy opens", () => {
  const from = policyOf().spec.ingress![0].from![0];
  const deployment = json('deploy/managed-runner/preview/deployment.template.json');
  assert.equal(deployment.metadata.namespace, EDGE);
  for (const [key, value] of Object.entries(from.podSelector!.matchLabels!)) assert.equal(deployment.spec.template.metadata.labels[key], value, key);
  const egress = json('deploy/managed-runner/preview/network-policy.template.json').spec.egress;
  assert.equal(egress.length, 1);
  assert.deepEqual(egress[0].ports, policyOf().spec.ingress![0].ports);
});

test('admission: exactly the policy of a live route is created, any expose policy is deleted, and nothing else passes', () => {
  assert.deepEqual(decideExposePolicyAdmission(request('CREATE', policyOf()), live, rules), { allowed: true, reason: 'AUTHORIZED' });
  // The API server fills in what it does: a uid, a time, fields in its own order.
  const sent = policyOf();
  const spec = sent.spec;
  sent.spec = { ingress: spec.ingress, policyTypes: spec.policyTypes, podSelector: spec.podSelector };
  Object.assign(sent.metadata, { uid: 'a-uid', creationTimestamp: '2026-12-24T00:00:00Z' });
  assert.equal(decideExposePolicyAdmission(request('CREATE', sent), live, rules).allowed, true);
  assert.equal(decideExposePolicyAdmission(request('DELETE', policyOf()), null, rules).allowed, true);
  assert.deepEqual(decideExposePolicyAdmission(request('DELETE', policyOf(), { userInfo: { username: 'kubernetes-admin' } }), null, rules), { allowed: true, reason: 'NOT_MANAGED' });

  // Unbacked: no row, no route, another deployment, a sandbox that does not run, or a switch that is off.
  const unbacked: Array<[string, ExposePolicyRow | null, Partial<typeof rules>, string]> = [
    ['no sandbox', null, {}, 'NO_RUNNING_SANDBOX'],
    ['no route', { ...live, routes: 0 }, {}, 'NO_LIVE_PREVIEW'],
    ['another deployment', { ...live, deploymentId: 'sbx-other' }, {}, 'NO_RUNNING_SANDBOX'],
    ['an Android device', { ...live, kind: 'ANDROID' }, {}, 'NO_RUNNING_SANDBOX'],
    ...(['STARTING', 'SEEDING', 'STOPPING', 'STOPPED', 'PURGED'] as const).map((state): [string, ExposePolicyRow, object, string] => [state, { ...live, state }, {}, 'NO_RUNNING_SANDBOX']),
    ["the account's switch off", { ...live, accountPreviews: false }, {}, 'PREVIEWS_OFF'],
    ["the deployment's switch off", live, { on: false }, 'PREVIEWS_OFF'],
    ['no edge in the profile', live, { edgeNamespace: null }, 'PREVIEWS_OFF'],
  ];
  for (const [what, row, over, code] of unbacked) refusedWith(decideExposePolicyAdmission(request('CREATE', policyOf()), row, { ...rules, ...over }), code, what);

  // Forged: anything but the builder's policy.
  const forged = (change: (policy: any) => void) => {
    const policy = policyOf();
    change(policy);
    return policy;
  };
  const forgeries: Array<[string, NetworkPolicy, string]> = [
    ['another port', forged((p) => { p.spec.ingress[0].ports[0].port = 22; }), 'NOT_THE_EXPOSE_POLICY'],
    ['no port, which is every port', forged((p) => { delete p.spec.ingress[0].ports; }), 'NOT_THE_EXPOSE_POLICY'],
    ['a second port', forged((p) => { p.spec.ingress[0].ports.push({ protocol: 'TCP', port: 7420 }); }), 'NOT_THE_EXPOSE_POLICY'],
    ['from anywhere', forged((p) => { p.spec.ingress[0].from = [{ ipBlock: { cidr: '0.0.0.0/0' } }]; }), 'NOT_THE_EXPOSE_POLICY'],
    ['from every Pod of the edge namespace', forged((p) => { delete p.spec.ingress[0].from[0].podSelector; }), 'NOT_THE_EXPOSE_POLICY'],
    ['from the edge label in any namespace', forged((p) => { p.spec.ingress[0].from[0].namespaceSelector = {}; }), 'NOT_THE_EXPOSE_POLICY'],
    ['from another namespace', policyOf({ edgeNamespace: 'orbit-cloud' }), 'NOT_THE_EXPOSE_POLICY'],
    ['a second rule', forged((p) => { p.spec.ingress.push({}); }), 'NOT_THE_EXPOSE_POLICY'],
    ['an egress rule', forged((p) => { p.spec.policyTypes.push('Egress'); p.spec.egress = [{}]; }), 'NOT_THE_EXPOSE_POLICY'],
    ['every Pod selected', forged((p) => { p.spec.podSelector = {}; }), 'NOT_THE_EXPOSE_POLICY'],
    ["another sandbox's Pod selected", forged((p) => { p.spec.podSelector.matchLabels['orbit.dev/sandbox'] = OTHER_SANDBOX; }), 'NOT_THE_EXPOSE_POLICY'],
    ["another deployment's label", policyOf({ deploymentId: 'sbx-other' }), 'NOT_THE_EXPOSE_POLICY'],
    ["another sandbox's Pod as owner", forged((p) => { p.metadata.ownerReferences[0].name = `sandbox-${OTHER_SANDBOX}-run`; }), 'NOT_THE_EXPOSE_POLICY'],
    ['no owner', forged((p) => { delete p.metadata.ownerReferences; }), 'NOT_OWNED_BY_THE_RUN_POD'],
  ];
  for (const [what, policy, code] of forgeries) refusedWith(decideExposePolicyAdmission(request('CREATE', policy), live, rules), code, what);

  // The operation, the namespace and the name.
  refusedWith(decideExposePolicyAdmission(request('UPDATE', policyOf()), live, rules), 'UNEXPECTED_OPERATION', 'an update');
  refusedWith(decideExposePolicyAdmission(request('CREATE', policyOf(), { namespace: 'orbit-cloud' }), live, rules), 'NOT_THE_SANDBOX_NAMESPACE', 'the runners\' namespace');
  const egress = json('deploy/managed-runner/sandbox/network-policy.template.json') as NetworkPolicy;
  assert.equal(egress.metadata.name, 'sandbox-egress');
  for (const operation of ['CREATE', 'UPDATE', 'DELETE']) refusedWith(decideExposePolicyAdmission(request(operation, egress), live, rules), 'NOT_AN_EXPOSE_POLICY', `sandbox-egress ${operation}`);
  refusedWith(decideExposePolicyAdmission(request('DELETE', null), live, rules), 'NOT_AN_EXPOSE_POLICY', 'a delete of the whole collection');
});

test("a route is open only on the run its key is of, and its host survives a client that folds case", () => {
  const started = new Date('2026-12-24T10:00:00.000Z');
  const route = {
    id: OTHER_SANDBOX, sandboxId: SANDBOX, serviceId: null, port: 5173, host: previewHost(SANDBOX, 5173, 'preview.invalid'), visibility: 'OWNER', publicUntil: null, publicUntilTurnedOff: false, publicBlockedAt: null, pendingPublicApproval: false,
    createdBySessionId: null, lastIngressAt: null, revokedAt: null, peerPublicKey: 'a'.repeat(64), peerRunStartedAt: started,
    startCommand: null, startCwd: null, startFailure: null, startClaimId: null, startClaimUntil: null, createdAt: started,
  } satisfies ManagedSandboxRoute;
  const stateOf = (over: Partial<ManagedSandboxRoute>, sandbox: Parameters<typeof previewView>[1]) => previewView({ ...route, ...over }, sandbox).state;
  assert.equal(stateOf({}, { state: 'RUNNING', runStartedAt: started }), 'LIVE');
  assert.equal(stateOf({}, { state: 'RUNNING', runStartedAt: new Date(started.getTime() + 1) }), 'STARTING', "an earlier run's key");
  assert.equal(stateOf({ peerPublicKey: null, peerRunStartedAt: null }, { state: 'RUNNING', runStartedAt: started }), 'STARTING');
  for (const state of ['STOPPING', 'STOPPED', 'FAILED'] as const) assert.equal(stateOf({}, { state, runStartedAt: started }), 'STOPPED', state);
  for (const state of ['WAKING', 'QUEUED', 'SEEDING'] as const) assert.equal(stateOf({}, { state, runStartedAt: started }), 'STARTING', state);
  assert.equal(stateOf({ revokedAt: started }, { state: 'RUNNING', runStartedAt: started }), 'REVOKED');

  const withCmd = previewView(
    { ...route, startCommand: 'npm run preview', startCwd: '/work/web' },
    { state: 'RUNNING', runStartedAt: started },
  );
  assert.deepEqual([withCmd.state, withCmd.command, withCmd.cwd, withCmd.failure], ['LIVE', 'npm run preview', '/work/web', null]);

  const failedRoute: ManagedSandboxRoute = {
    ...route,
    peerPublicKey: null,
    peerRunStartedAt: started,
    startCommand: 'npm run preview',
    startCwd: '/work/web',
    startFailure: 'The preview app on port 5173 exited with code 1 before listening.',
  };
  assert.equal(previewIsFailed(failedRoute, { state: 'RUNNING', runStartedAt: started }), true);
  const failedView = previewView(failedRoute, { state: 'RUNNING', runStartedAt: started });
  assert.deepEqual(
    [failedView.state, failedView.command, failedView.cwd, failedView.failure],
    ['FAILED', 'npm run preview', '/work/web', failedRoute.startFailure],
  );
  const stoppedFailed = previewView(failedRoute, { state: 'STOPPED', runStartedAt: started });
  assert.deepEqual([stoppedFailed.state, stoppedFailed.command, stoppedFailed.failure], ['STOPPED', 'npm run preview', null]);
  const wokenFailed = previewView(failedRoute, { state: 'RUNNING', runStartedAt: new Date(started.getTime() + 1_000) });
  assert.deepEqual([wokenFailed.state, wokenFailed.failure], ['STARTING', null]);

  const label = previewHost(SANDBOX, 65_535, 'preview.invalid').split('.')[0];
  assert.match(label, /^[a-z0-9-]{1,63}$/);
  assert.equal(label, `p-65535-${SANDBOX.replace(/-/g, '')}`);
  assert.equal(accountPreviewsEnabled({ preferences: {} }), true);
  assert.equal(accountPreviewsEnabled({ preferences: { previewsEnabled: false } }), false);
});

test("previewView reports every step and failure reason in section 3's tables, including a sleeping managed runner", () => {
  const started = new Date('2026-12-30T02:00:00.000Z');
  const ACCOUNT = '0196a3c4-1b2d-7e3f-8a4b-111111111111';
  const SESSION = '0196a3c4-1b2d-7e3f-8a4b-222222222222';
  const RUNNER = '0196a3c4-1b2d-7e3f-8a4b-333333333333';
  const baseRoute: ManagedSandboxRoute = {
    id: OTHER_SANDBOX,
    sandboxId: SANDBOX,
    serviceId: null,
    port: 5173,
    host: previewHost(SANDBOX, 5173, 'preview.invalid'),
    visibility: 'OWNER',
    publicUntil: null,
    publicUntilTurnedOff: false,
    publicBlockedAt: null,
    pendingPublicApproval: false,
    createdBySessionId: SESSION,
    lastIngressAt: null,
    revokedAt: null,
    peerPublicKey: null,
    peerRunStartedAt: null,
    startCommand: 'npx vite --host 127.0.0.1 --port 5173',
    startCwd: '/mnt/worktree/app',
    startFailure: null,
    startClaimId: null,
    startClaimUntil: null,
    createdAt: started,
  };
  const sessionOf = (managementState = 'READY', desiredState = 'RUNNING', capabilities: string[] = [PREVIEW_MOUNT_V1]): PreviewSandboxContext['runsForSession'] => ({
    turnState: null,
    finishedAt: null,
    endReason: null,
    completedAt: null,
    archivedAt: null,
    deletedAt: null,
    ownerId: ACCOUNT,
    assignedRunnerId: RUNNER,
    assignedRunner: {
      capabilities,
      managedRunner: { desiredState, managementState },
    },
  });
  const baseSandbox = (over: Partial<PreviewSandboxContext> = {}): PreviewSandboxContext => ({
    accountId: ACCOUNT,
    kind: 'LINUX',
    state: 'RUNNING',
    hasRun: true,
    runStartedAt: started,
    runsForSessionId: SESSION,
    keptMountSessionId: SESSION,
    keptMountId: 'm1',
    keptMountState: 'WAITING',
    keptMountSince: started,
    keptMountReason: null,
    account: { preferences: {}, user: { preferences: {} } },
    execs: [],
    runsForSession: sessionOf(),
    ...over,
  });

  // Table 1 steps:
  // 1. Stopped (runner asleep vs awake vs pre-release without wish)
  const stoppedAsleep = previewView(baseRoute, baseSandbox({ state: 'STOPPED', runsForSession: sessionOf('SLEEPING', 'SLEEPING') }), started);
  assert.deepEqual([stoppedAsleep.state, stoppedAsleep.runnerSleeping, stoppedAsleep.filesStep, stoppedAsleep.filesReason], ['STOPPED', true, undefined, undefined]);
  const stoppedAwake = previewView(baseRoute, baseSandbox({ state: 'STOPPED', runsForSession: sessionOf('READY', 'RUNNING') }), started);
  assert.equal(stoppedAwake.runnerSleeping, undefined);
  const stoppedNoWish = previewView(baseRoute, baseSandbox({ state: 'STOPPED', keptMountSessionId: null, runsForSession: sessionOf('SLEEPING', 'SLEEPING') }), started);
  assert.equal(stoppedNoWish.runnerSleeping, undefined);

  // 2 & 3. Sandbox waits for room (QUEUED) and Sandbox wakes (WAKING)
  assert.deepEqual(
    [previewView(baseRoute, baseSandbox({ state: 'QUEUED' }), started).state, previewView(baseRoute, baseSandbox({ state: 'QUEUED' }), started).filesStep],
    ['STARTING', undefined],
  );
  assert.deepEqual(
    [previewView(baseRoute, baseSandbox({ state: 'WAKING' }), started).state, previewView(baseRoute, baseSandbox({ state: 'WAKING' }), started).filesStep],
    ['STARTING', undefined],
  );

  // 4. Runner wakes
  for (const mrState of ['SLEEPING', 'REQUESTED', 'PROVISIONING', 'STARTING', 'DRAINING']) {
    const view = previewView(baseRoute, baseSandbox({ runsForSession: sessionOf(mrState, 'RUNNING') }), started);
    assert.deepEqual([view.state, view.filesStep, view.filesReason], ['STARTING', 'WAKING_RUNNER', undefined], mrState);
  }
  // 5. Runner waits for a place
  const waitingCap = previewView(baseRoute, baseSandbox({ runsForSession: sessionOf('WAITING_CAPACITY', 'RUNNING') }), started);
  assert.deepEqual([waitingCap.state, waitingCap.filesStep], ['STARTING', 'RUNNER_WAITING_CAPACITY']);
  // 6. Files being connected
  const connecting = previewView(baseRoute, baseSandbox({ runsForSession: sessionOf('READY', 'RUNNING') }), started);
  assert.deepEqual([connecting.state, connecting.filesStep], ['STARTING', 'CONNECTING_FILES']);
  // 7. App starts (files CONNECTED, app not live yet)
  const appStarting = previewView(baseRoute, baseSandbox({ keptMountState: 'CONNECTED', execs: [{ commandId: 'm1', sessionId: SESSION }] }), started);
  assert.deepEqual([appStarting.state, appStarting.filesStep, appStarting.filesReason], ['STARTING', undefined, undefined]);
  // 8. Live
  const liveRoute: ManagedSandboxRoute = { ...baseRoute, peerPublicKey: 'b'.repeat(64), peerRunStartedAt: started };
  const liveConnected = previewView(liveRoute, baseSandbox({ keptMountState: 'CONNECTED', execs: [{ commandId: 'm1', sessionId: SESSION }] }), started);
  assert.deepEqual([liveConnected.state, liveConnected.filesStep, liveConnected.filesReason], ['LIVE', undefined, undefined]);
  // 9. Files lost while live
  const reconnecting = previewView(liveRoute, baseSandbox({ keptMountState: 'WAITING', keptMountSince: started }), started);
  assert.deepEqual([reconnecting.state, reconnecting.filesStep, reconnecting.filesReason], ['LIVE', 'RECONNECTING_FILES', undefined]);

  // Table 2 failure reasons:
  const overdueAt = new Date(started.getTime() + PREVIEW_MOUNT_WAIT_MS);
  // 1. The runner did not answer within three minutes
  const noAnswer = previewView(baseRoute, baseSandbox({ runsForSession: sessionOf('SLEEPING', 'RUNNING') }), overdueAt);
  assert.equal(noAnswer.filesReason, 'RUNNER_NO_ANSWER');
  // 2. It got no free place in that time
  const noPlace = previewView(baseRoute, baseSandbox({ runsForSession: sessionOf('WAITING_CAPACITY', 'RUNNING') }), overdueAt);
  assert.equal(noPlace.filesReason, 'RUNNER_NO_CAPACITY');
  // 3. The checkout is gone (the app's own error is only its files' absence, and is not shown)
  const failedAppRoute: ManagedSandboxRoute = { ...baseRoute, peerRunStartedAt: started, startFailure: 'Exited with code 1' };
  const checkoutGone = previewView(failedAppRoute, baseSandbox({ keptMountState: 'REFUSED', keptMountReason: 'CHECKOUT_GONE' }), started);
  assert.deepEqual([checkoutGone.state, checkoutGone.filesReason, checkoutGone.failure], ['FAILED', 'CHECKOUT_GONE', null]);
  // Nor is it while the files are being connected again.
  const reconnectingFailed = previewView(failedAppRoute, baseSandbox({ keptMountState: 'WAITING', keptMountSince: started }), started);
  assert.deepEqual([reconnectingFailed.state, reconnectingFailed.filesStep !== undefined, reconnectingFailed.failure], ['FAILED', true, null]);
  // 4. Lost three times in ten minutes (also while live)
  const lostWhileLive = previewView(liveRoute, baseSandbox({ keptMountState: 'REFUSED', keptMountReason: 'LOST_TOO_OFTEN' }), started);
  assert.deepEqual([lostWhileLive.state, lostWhileLive.filesReason, lostWhileLive.failure], ['LIVE', 'LOST_TOO_OFTEN', null]);
  // 5. Another mount is live (app not started -> state FAILED, failure null)
  const otherMount = previewView(baseRoute, baseSandbox({ keptMountState: 'REFUSED', keptMountReason: 'OTHER_MOUNT', execs: [{ commandId: 'other', sessionId: SESSION }] }), started);
  assert.deepEqual([otherMount.state, otherMount.filesReason, otherMount.failure], ['FAILED', 'OTHER_MOUNT', null]);
  // 6. No saved settings, or nothing to wait for (public, read-write, self-hosted, moved, woken by another session, pre-release)
  assert.equal(previewView(failedAppRoute, baseSandbox({ keptMountState: 'REFUSED', keptMountReason: 'NO_SETTINGS' }), started).filesReason, 'ASK_AGENT');
  assert.equal(previewView(failedAppRoute, baseSandbox({ keptMountSessionId: null }), started).filesReason, 'ASK_AGENT');
  assert.equal(previewView(failedAppRoute, baseSandbox({ runsForSessionId: '0196a3c4-1b2d-7e3f-8a4b-999999999999' }), started).filesReason, 'ASK_AGENT');
  assert.equal(previewView({ ...failedAppRoute, visibility: 'PUBLIC', publicUntil: new Date(started.getTime() + 60_000) }, baseSandbox(), started).filesReason, 'ASK_AGENT');
  assert.equal(previewView(failedAppRoute, baseSandbox({ runsForSession: sessionOf('READY', 'RUNNING', []) }), started).filesReason, 'ASK_AGENT');
  // 7. The app itself fails (files connected -> no filesReason, only failure)
  const appOnlyFail = previewView(failedAppRoute, baseSandbox({ keptMountState: 'CONNECTED', execs: [{ commandId: 'm1', sessionId: SESSION }] }), started);
  assert.deepEqual([appOnlyFail.state, appOnlyFail.filesReason, appOnlyFail.failure], ['FAILED', undefined, 'Exited with code 1']);
});

test('a start marks both of its streams before the app writes, and enters its directory after that', () => {
  const cwd = realpathSync(mkdtempSync(path.join(tmpdir(), 'preview start ')));
  const run = (command: string, dir: string) => {
    const [exe, ...args] = previewStartArgv('preview-1-2-abc', command, dir);
    const { status, stdout, stderr } = spawnSync(exe, args, { encoding: 'utf8', cwd: '/' });
    return { status, out: stdout.split('\n').filter(Boolean), err: stderr.split('\n').filter(Boolean) };
  };
  const mark = 'orbit-preview-start preview-1-2-abc';
  assert.deepEqual(run('pwd; echo "it\'s $((1 + 1))" >&2; exit 3', cwd), { status: 3, out: [mark, cwd], err: [mark, "it's 2"] });
  const missing = run('echo never', `${cwd}/gone`);
  assert.deepEqual([missing.status, missing.out, missing.err[0]], [126, [mark], mark]);
  assert.match(missing.err[1], /gone/);
});
