/**
 * The egress NetworkPolicies a cluster operator applies beside the managed runners
 * (deploy/managed-runner/network/README.md): the runner namespace's, the Drive plugin namespace's, and the script
 * that proves either is enforced. The apiserver creates none of them; this holds the templates to what the README
 * and docs/sandbox-design.md say they refuse.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { readYaml } from '../test-support/read-yaml';
import { SANDBOX_CANARY_COMMAND, SANDBOX_PROBE_TARGETS_ENV, SANDBOX_RESOLVERS_ENV } from './managed-sandbox-pods';

const REPO = path.resolve(__dirname, '../../../..');
const text = (relative: string) => readFileSync(path.join(REPO, relative), 'utf8');
const RUNNER = 'deploy/managed-runner/network/runner-egress.template.json';
const DRIVE = 'deploy/managed-runner/drive-csi/network-policy.template.yaml';
const SANDBOX = 'deploy/managed-runner/sandbox/network-policy.template.json';

/** Every private, shared, link-local, loopback and reserved IPv4 range. */
const FIXED = [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4',
];
const DNS_RULE = {
  to: [{
    namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } },
    podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } },
  }],
  ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }],
};
const PUBLIC_RULE = { to: [{ ipBlock: { cidr: '0.0.0.0/0', except: [...FIXED, '__RUNNER_BLOCKED_CIDRS__'] } }] };

const inRange = (ip: string, cidr: string) => {
  const n = (a: string) => a.split('.').reduce((v, o) => v * 256 + Number(o), 0);
  const [base, bits] = cidr.split('/');
  const size = 2 ** (32 - Number(bits));
  return Math.floor(n(ip) / size) === Math.floor(n(base) / size);
};

test('the runner policy: egress only, to the cluster DNS and to public IPv4, and to nothing private', () => {
  const policy = JSON.parse(text(RUNNER));
  assert.equal(policy.kind, 'NetworkPolicy');
  assert.equal(policy.metadata.name, 'runner-egress');
  assert.equal(policy.metadata.namespace, '__MANAGED_RUNNER_NAMESPACE__');
  assert.deepEqual(policy.spec.podSelector, {}, 'every Pod of the namespace');
  assert.deepEqual(policy.spec.policyTypes, ['Egress'], 'ingress stays as the cluster has it');
  assert.equal(policy.spec.ingress, undefined);
  // The DNS rule is a selector, never an address; the public rule has no ports, one peer and no IPv6 block.
  assert.deepEqual(policy.spec.egress, [DNS_RULE, PUBLIC_RULE]);
  // orbit-prod, the node, the Ceph host (by both of its addresses), the registry's old host, the API Service, the
  // LAN router and the metadata address all fall in the refused ranges.
  for (const ip of ['10.66.0.4', '10.66.0.3', '10.66.0.2', '10.66.0.1', '10.43.0.1', '10.42.0.5', '192.168.1.12', '192.168.1.1', '169.254.169.254']) {
    assert.ok(FIXED.some((cidr) => inRange(ip, cidr)), `${ip} is refused`);
  }
});

test('the sandbox policy and the runner policy refuse the same fixed ranges', () => {
  const sandbox: string[] = JSON.parse(text(SANDBOX)).spec.egress[0].to[0].ipBlock.except;
  assert.deepEqual(sandbox, [...FIXED, '__SANDBOX_BLOCKED_CIDRS__'], 'a range added to one template belongs in the other');
});

test('the Drive plugin policy: the runner policy, and the Kubernetes API server by its one address and port', () => {
  const policy = readYaml(text(DRIVE)) as { metadata: Record<string, unknown>; spec: Record<string, unknown> };
  assert.equal(policy.metadata.name, 'drive-csi-egress');
  assert.equal(policy.metadata.namespace, 'orbit-drive-system');
  assert.deepEqual(policy.spec.podSelector, {});
  assert.deepEqual(policy.spec.policyTypes, ['Egress']);
  assert.equal(policy.spec.ingress, undefined);
  assert.deepEqual(policy.spec.egress, [
    DNS_RULE,
    { to: [{ ipBlock: { cidr: '__KUBE_APISERVER_ADDRESS__/32' } }], ports: [{ protocol: 'TCP', port: '__KUBE_APISERVER_PORT__' }] },
    PUBLIC_RULE,
  ]);
});

test('verify.sh runs the sandbox supervisor\'s canary, with the names the supervisor reads', () => {
  const script = text('deploy/managed-runner/network/verify.sh');
  assert.ok(script.includes(JSON.stringify(SANDBOX_CANARY_COMMAND).replace(',', ', ')), 'the canary command');
  for (const name of [SANDBOX_PROBE_TARGETS_ENV, SANDBOX_RESOLVERS_ENV]) assert.ok(script.includes(`\\"${name}\\"`), name);
  assert.match(script, /"automountServiceAccountToken": false/);
  assert.match(script, /"activeDeadlineSeconds": 120/);
});

test('the internal route is one hole the README adds by hand: one /32 and TCP 443, never in the template', () => {
  const readme = text('deploy/managed-runner/network/README.md');
  const section = readme.slice(readme.indexOf("## The deployment's internal address"), readme.indexOf('## Verify'));
  const added = /\.spec\.egress \+= (\[.*\])'/.exec(section);
  assert.ok(added, 'the section appends one rule with jq');
  const rule = JSON.parse(added[1].replace('$cidr', '"10.66.0.4/32"'));
  // The same transformation, applied to the template as an operator renders it.
  const policy = JSON.parse(text(RUNNER));
  policy.spec.egress.push(...rule);
  assert.equal(policy.spec.egress.length, 3);
  assert.deepEqual(policy.spec.egress[2], { to: [{ ipBlock: { cidr: '10.66.0.4/32' } }], ports: [{ protocol: 'TCP', port: 443 }] });
  // The template names no private address of its own: a deployment without the route gets no hole.
  assert.doesNotMatch(text(RUNNER), /"cidr": "(10\.|192\.168\.|172\.)/);
});

test('the Drive plugin takes the internal route only by hand: its hostAliases are commented out, its server stays public', () => {
  const daemonset = text('deploy/managed-runner/drive-csi/daemonset.yaml');
  const spec = (readYaml(daemonset) as { spec: { template: { spec: Record<string, unknown> } } }).spec.template.spec;
  assert.equal(spec.hostAliases, undefined, 'a deployment without the route gets no alias');
  assert.match(daemonset, /^ {6}# hostAliases:\n {6}# {3}- ip: __ORBIT_INTERNAL_ADDRESS__\n {6}# {5}hostnames:\n {6}# {7}- __ORBIT_HOST__$/m);
  const args = (spec.containers as Array<{ name: string; args: string[] }>).find((c) => c.name === 'plugin')!.args;
  assert.deepEqual(args.filter((arg) => arg.startsWith('--server=')), ['--server=__ORBIT_HTTPS_URL__']);
});
