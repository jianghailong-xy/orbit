/**
 * A mount's direct path, its setup and its bounds, without a database (sandbox-mount-direct.ts;
 * docs/sandbox-worktree-mount-plan.md §6.13.6, §6.13.7): the peer policy the grant writes, the admission webhook's
 * decision on the sandbox manager's NetworkPolicy requests, how a policy already there is kept or replaced, the
 * profile's switch, and the cluster kit (deploy/managed-runner/mount-direct) held to what the decision assumes. The
 * grant, the claim and the webhook against a real database are sandbox-mount-direct.pg.spec.ts.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { FakeKubeCluster } from '../test-support/fake-kube-client';
import { testManagedRunnerProfile } from '../test-support/managed-runner-profile.fixture';
import type { NetworkPolicy } from './kube-client';
import { parseManagedRunnerProfile, SANDBOX_NAMESPACE } from './managed-runner-profile';
import { RUNNER_ANNOTATION } from './managed-runner-resources';
import { SANDBOX_POD_LABEL } from './managed-sandbox-pods';
import {
  buildMountPeerPolicy,
  decideMountPeerPolicyAdmission,
  MOUNT_DIRECT_PORT,
  sandboxOfMountPeerPolicy,
  writeMountPeerPolicy,
  type MountPeerRow,
  type PolicyAdmissionRequest,
} from './sandbox-mount-direct';

const REPO = path.resolve(__dirname, '../../../..');
const json = (relative: string) => JSON.parse(readFileSync(path.join(REPO, relative), 'utf8'));
const SANDBOX = '0196a3c4-1b2d-7e3f-8a4b-5c6d7e8f9a0b';
const OTHER_SANDBOX = '0196a3c4-1b2d-7e3f-8a4b-000000000000';
const RUNNER = '0196a3c4-2222-7e3f-8a4b-5c6d7e8f9a0b';
const OTHER_RUNNER = '0196a3c4-3333-7e3f-8a4b-5c6d7e8f9a0b';
const POD_UID = '6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const DEPLOYMENT = 'sbx-test';
const MANAGER = 'system:serviceaccount:orbit-cloud-sandboxes:orbit-sandbox-manager';
const RUNNERS = 'orbit-cloud-test';

const peer = { namespace: SANDBOX_NAMESPACE, deploymentId: DEPLOYMENT, sandboxId: SANDBOX, runPodUid: POD_UID, runnerId: RUNNER, runnerNamespace: RUNNERS };
const policyOf = (over: Partial<typeof peer> = {}) => buildMountPeerPolicy({ ...peer, ...over });
const rules = { namespace: SANDBOX_NAMESPACE, managerUsername: MANAGER, deploymentId: DEPLOYMENT, runnerNamespace: RUNNERS, on: true };
const mounted: MountPeerRow = { deploymentId: DEPLOYMENT, runnerId: RUNNER };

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

const refusedWith = (decision: ReturnType<typeof decideMountPeerPolicyAdmission>, code: string, label: string) => {
  assert.equal(decision.allowed, false, `${label}: admitted`);
  assert.equal((decision as { code: string }).code, code, `${label}: ${JSON.stringify(decision)}`);
};

test("the peer policy: the run Pod's TCP 7420, from the mounting runner's Pod and nothing else", () => {
  assert.deepEqual(policyOf(), {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: {
      name: `mount-peer-${SANDBOX}`,
      namespace: 'orbit-cloud-sandboxes',
      labels: { 'app.kubernetes.io/name': 'orbit-sandbox', 'orbit.dev/deployment': DEPLOYMENT, 'orbit.dev/sandbox': SANDBOX },
      // The run Pod owns it: a stop takes the policy with the Pod.
      ownerReferences: [{ apiVersion: 'v1', kind: 'Pod', name: `sandbox-${SANDBOX}-run`, uid: POD_UID }],
    },
    spec: {
      podSelector: { matchLabels: { 'orbit.dev/sandbox': SANDBOX, 'orbit.dev/sandbox-pod': 'run' } },
      // Ingress only: the sandbox's egress stays sandbox-egress's, public IPv4 alone.
      policyTypes: ['Ingress'],
      ingress: [{
        // One peer with both selectors: a Pod of the runners' namespace AND labelled with the mounting runner.
        from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': RUNNERS } }, podSelector: { matchLabels: { 'orbit.dev/runner-id': RUNNER } } }],
        ports: [{ protocol: 'TCP', port: 7420 }],
      }],
    },
  });
  assert.equal(MOUNT_DIRECT_PORT, 7420, 'the daemon\'s port (contracts/sandbox-mount/v1 §11)');
  assert.equal(sandboxOfMountPeerPolicy(`mount-peer-${SANDBOX}`), SANDBOX);
  for (const name of ['sandbox-egress', 'mount-peer-', `mount-peer-${SANDBOX.toUpperCase()}`, `mount-peer-${SANDBOX}x`, `x-mount-peer-${SANDBOX}`, undefined]) {
    assert.equal(sandboxOfMountPeerPolicy(name), null, String(name));
  }
});

test("the webhook admits the manager's peer policy only as the mount's row makes it, a peer policy's delete, and nothing else", () => {
  const exact = policyOf();
  assert.deepEqual(decideMountPeerPolicyAdmission(request('CREATE', exact), mounted, rules), { allowed: true, reason: 'AUTHORIZED' });
  // The API server's own fields beside it change nothing: what the policy states is compared, not its bookkeeping.
  const stored = structuredClone(exact);
  Object.assign(stored.metadata, { uid: 'u', resourceVersion: '7', creationTimestamp: '2026-12-10T00:00:00Z', generation: 1, managedFields: [{}] });
  assert.deepEqual(decideMountPeerPolicyAdmission(request('CREATE', stored), mounted, rules), { allowed: true, reason: 'AUTHORIZED' });
  assert.deepEqual(decideMountPeerPolicyAdmission(request('DELETE', exact), null, rules), { allowed: true, reason: 'AUTHORIZED' }, 'a delete of a peer policy, mount or no mount');
  assert.deepEqual(decideMountPeerPolicyAdmission(request('DELETE', exact), null, { ...rules, on: false }), { allowed: true, reason: 'AUTHORIZED' }, 'and with the switch off');
  // Anyone else's request is not the manager's to bound: an operator's kubectl never reaches this decision anyway.
  const allowAll: NetworkPolicy = { apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy', metadata: { name: 'allow-all', namespace: SANDBOX_NAMESPACE }, spec: { podSelector: {}, policyTypes: ['Ingress'], ingress: [{}] } };
  assert.deepEqual(decideMountPeerPolicyAdmission(request('CREATE', allowAll, { userInfo: { username: 'kubernetes-admin' } }), null, rules), { allowed: true, reason: 'NOT_MANAGED' });

  const changed = (change: (p: NetworkPolicy) => void) => {
    const p = structuredClone(exact);
    change(p);
    return p;
  };
  const cases: Array<[string, PolicyAdmissionRequest, MountPeerRow | null, string, Partial<typeof rules>?]> = [
    ['sandbox-egress deleted', request('DELETE', { ...allowAll, metadata: { name: 'sandbox-egress', namespace: SANDBOX_NAMESPACE } }), null, 'NOT_A_MOUNT_PEER_POLICY'],
    ['a policy of another name', request('CREATE', allowAll), mounted, 'NOT_A_MOUNT_PEER_POLICY'],
    ['in another namespace', request('CREATE', exact, { namespace: 'orbit-cloud' }), mounted, 'NOT_THE_SANDBOX_NAMESPACE'],
    ['an update of a peer policy', request('UPDATE', exact), mounted, 'UNEXPECTED_OPERATION'],
    ['with the switch off', request('CREATE', exact), mounted, 'MOUNT_DIRECT_OFF', { on: false }],
    ['for a sandbox with no running mount', request('CREATE', exact), null, 'NO_RUNNING_MOUNT'],
    ["for another deployment's mount", request('CREATE', exact), { ...mounted, deploymentId: 'other' }, 'NO_RUNNING_MOUNT'],
    ['for a mount whose session is on no runner', request('CREATE', exact), { ...mounted, runnerId: null }, 'NO_MOUNTING_RUNNER'],
    ['owned by nothing', request('CREATE', changed((p) => delete p.metadata.ownerReferences)), mounted, 'NOT_OWNED_BY_THE_RUN_POD'],
    ["letting in another runner's Pod", request('CREATE', policyOf({ runnerId: OTHER_RUNNER })), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ["selecting another sandbox's Pod", request('CREATE', changed((p) => (p.spec.podSelector = { matchLabels: { 'orbit.dev/sandbox': OTHER_SANDBOX, 'orbit.dev/sandbox-pod': 'run' } }))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['every Pod of the namespace selected', request('CREATE', changed((p) => (p.spec.podSelector = {}))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['every Pod of the runners\' namespace let in', request('CREATE', changed((p) => delete (p.spec.ingress as Array<{ from: Array<Record<string, unknown>> }>)[0].from[0].podSelector)), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['any namespace let in', request('CREATE', changed((p) => delete (p.spec.ingress as Array<{ from: Array<Record<string, unknown>> }>)[0].from[0].namespaceSelector)), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['every port', request('CREATE', changed((p) => delete (p.spec.ingress as Array<Record<string, unknown>>)[0].ports)), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['another port beside it', request('CREATE', changed((p) => (p.spec.ingress as Array<{ ports: unknown[] }>)[0].ports.push({ protocol: 'TCP', port: 22 }))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['an ipBlock beside the runner', request('CREATE', changed((p) => (p.spec.ingress as Array<{ from: unknown[] }>)[0].from.push({ ipBlock: { cidr: '0.0.0.0/0' } }))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['an egress rule', request('CREATE', changed((p) => Object.assign(p.spec, { policyTypes: ['Ingress', 'Egress'], egress: [{}] }))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['a label more', request('CREATE', changed((p) => (p.metadata.labels!.extra = 'x'))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['owned by another kind', request('CREATE', changed((p) => (p.metadata.ownerReferences![0].kind = 'Deployment'))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['a second owner', request('CREATE', changed((p) => p.metadata.ownerReferences!.push({ apiVersion: 'v1', kind: 'Pod', name: 'x', uid: 'y' }))), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
    ['named for one sandbox, selecting another', request('CREATE', policyOf({ sandboxId: OTHER_SANDBOX }), { name: `mount-peer-${SANDBOX}` }), mounted, 'NOT_THE_MOUNT_PEER_POLICY'],
  ];
  for (const [label, req, row, code, over] of cases) refusedWith(decideMountPeerPolicyAdmission(req, row, { ...rules, ...over }), code, label);
});

test('a peer policy already there is kept when it is this one, and replaced, by its UID, when it is not', async () => {
  const cluster = new FakeKubeCluster(SANDBOX_NAMESPACE);
  const kube = cluster.sandboxClient({ username: MANAGER });
  await writeMountPeerPolicy(kube, policyOf());
  const first = await kube.networkPolicies.get(`mount-peer-${SANDBOX}`);
  assert.ok(first?.metadata.uid);
  // A grant again for the same mount and runner, after a lost control socket: kept as it is.
  await writeMountPeerPolicy(kube, policyOf());
  assert.equal((await kube.networkPolicies.get(`mount-peer-${SANDBOX}`))?.metadata.uid, first.metadata.uid, 'kept');
  // Another mount of the sandbox, on another runner, or the sandbox woken into a new run Pod: replaced.
  for (const over of [{ runnerId: OTHER_RUNNER }, { runPodUid: '00000000-0000-4000-8000-000000000001' }]) {
    const before = await kube.networkPolicies.get(`mount-peer-${SANDBOX}`);
    await writeMountPeerPolicy(kube, policyOf(over));
    const after = await kube.networkPolicies.get(`mount-peer-${SANDBOX}`);
    assert.notEqual(after?.metadata.uid, before?.metadata.uid, `${JSON.stringify(over)}: replaced`);
    assert.deepEqual(after?.spec, policyOf(over).spec);
  }
});

test("the profile's switch is off unless it says true", () => {
  const parse = (value: unknown) => {
    const profile = structuredClone(testManagedRunnerProfile({ sandbox: true })) as unknown as { sandbox: Record<string, unknown> };
    if (value !== undefined) profile.sandbox.mountDirect = value;
    return parseManagedRunnerProfile(profile);
  };
  const sandboxOf = (result: ReturnType<typeof parse>) => (result.ok ? (result.profile as { sandbox?: Record<string, unknown> }).sandbox : undefined);
  assert.equal(sandboxOf(parse(true))?.mountDirect, true);
  for (const value of [undefined, false]) {
    const off = sandboxOf(parse(value));
    assert.ok(off && !('mountDirect' in off), String(value));
  }
  for (const value of ['true', 1, null]) {
    const refused = parse(value);
    assert.ok(!refused.ok && refused.problems.includes('sandbox.mountDirect must be true or false'), JSON.stringify(value));
  }
});

test('the kit: the Role, the webhook configuration and the runner side are what the decision assumes', () => {
  const KIT = 'deploy/managed-runner/mount-direct';
  const base = json('deploy/managed-runner/sandbox/manager-rbac.json').items as any[];
  const account = base.find((i) => i.kind === 'ServiceAccount');
  assert.equal(`system:serviceaccount:${account.metadata.namespace}:${account.metadata.name}`, MANAGER);
  assert.ok(!base.flatMap((i) => i.rules ?? []).some((r: { resources: string[] }) => r.resources.includes('networkpolicies')),
    'the sandbox kit grants no NetworkPolicy right: it comes with this kit, which turning the path on applies');

  const items = json(`${KIT}/manager-rbac.json`).items as any[];
  assert.deepEqual(items.map((i) => i.kind).sort(), ['Role', 'RoleBinding']);
  const role = items.find((i) => i.kind === 'Role');
  assert.equal(role.metadata.namespace, SANDBOX_NAMESPACE, 'in the sandbox namespace only');
  assert.deepEqual(role.rules, [{ apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: ['get', 'list', 'create', 'delete'] }],
    'no update or patch: a peer policy is replaced, never changed');
  const binding = items.find((i) => i.kind === 'RoleBinding');
  assert.deepEqual(binding.subjects, [{ kind: 'ServiceAccount', name: account.metadata.name, namespace: SANDBOX_NAMESPACE }]);
  assert.deepEqual(binding.roleRef, { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: role.metadata.name });

  const hook = json(`${KIT}/policy-admission-webhook.template.json`);
  const exec = json('deploy/managed-runner/admission/sandbox-exec-admission-webhook.template.json').webhooks[0];
  assert.equal(hook.webhooks.length, 1);
  const [w] = hook.webhooks;
  assert.equal(w.failurePolicy, 'Fail', 'Orbit down: the manager writes no policy, and the mount stays on the relay');
  assert.equal(w.sideEffects, 'None');
  assert.equal(w.namespaceSelector, undefined, 'every namespace: the manager is refused outside its own');
  assert.deepEqual(w.rules, [{ apiGroups: ['networking.k8s.io'], apiVersions: ['v1'], operations: ['CREATE', 'UPDATE', 'DELETE'], resources: ['networkpolicies'], scope: 'Namespaced' }]);
  assert.deepEqual(w.matchConditions, exec.matchConditions, "only the manager's own requests: an operator's kubectl never reaches Orbit");
  assert.equal(w.clientConfig.url, exec.clientConfig.url);

  const runner = json(`${KIT}/runner-egress.template.json`);
  const egress = json('deploy/managed-runner/network/runner-egress.template.json');
  assert.equal(runner.metadata.namespace, egress.metadata.namespace, "the runners' namespace, as runner-egress renders it");
  assert.notEqual(runner.metadata.name, egress.metadata.name, 'a policy of its own: runner-egress is unchanged');
  assert.deepEqual(runner.spec.podSelector, { matchExpressions: [{ key: RUNNER_ANNOTATION, operator: 'Exists' }] }, "runner Pods: the label the Pod guard keeps to them");
  assert.deepEqual(runner.spec.policyTypes, ['Egress']);
  assert.deepEqual(runner.spec.egress, [{
    to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': SANDBOX_NAMESPACE } }, podSelector: { matchLabels: { [SANDBOX_POD_LABEL]: 'run' } } }],
    ports: [{ protocol: 'TCP', port: MOUNT_DIRECT_PORT }],
  }], "the sandboxes' run Pods, on the direct port alone");
});
