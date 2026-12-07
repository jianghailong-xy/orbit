import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { KubeEvent, Pod } from './kube-client';
import {
  cleanKubernetesText,
  eventClause,
  quoteKubernetes,
  readStuckPod,
  STUCK_QUOTE_MAX,
  type StuckReasonContext,
} from './sandbox-stuck-reason';

/**
 * §16.12's cleaning function (docs/sandbox-design.md, S34) on Kubernetes' own messages, one of each case the design
 * names: an Unschedulable condition, FailedAttachVolume, FailedMount, FailedCreatePodSandBox with its network
 * addresses, and ErrImagePull from the deployment's registry and from a public one. No IP address, host:port, node
 * name, cluster DNS name or volume handle survives; the agent's own image reference does; the length rule holds.
 */

const DIGEST = 'sha256:5653ad480628c1c5b7a59b2c6d26fbb3e57ad1c88b1b7bd0d38c50b0ab4e81a0';
const DEFAULT_IMAGE = `10.66.0.1:5000/orbit-sandbox@${DIGEST}`;
const NODE = 'wikova-03';
const PG_DIGEST = 'sha256:0b7c56b2d34e5c0d9f0a6e3d8f3c7a8a2b1c9d0e4f5a6b7c8d9e0f1a2b3c4d5e';

const agent: StuckReasonContext = { imageRef: 'postgres:17', imageDigest: PG_DIGEST, defaultImage: DEFAULT_IMAGE, nodeNames: [NODE] };
const orbitImage: StuckReasonContext = { imageRef: DEFAULT_IMAGE, imageDigest: DIGEST, defaultImage: DEFAULT_IMAGE, nodeNames: [NODE] };

/** What no quote may carry (§12.15): an IP address, a host:port, the node's name, a cluster DNS name, a volume handle. */
function assertClean(text: string): void {
  assert.doesNotMatch(text, /\b\d{1,3}(?:\.\d{1,3}){3}\b/, `an IPv4 address in: ${text}`);
  assert.doesNotMatch(text, /\b[a-zA-Z][\w.-]*:\d{2,5}\b/, `a host:port in: ${text}`);
  assert.doesNotMatch(text, /\bfd00:|\b[0-9a-f]{1,4}::[0-9a-f]/i, `an IPv6 address in: ${text}`);
  assert.ok(!text.includes(NODE), `the node's name in: ${text}`);
  assert.doesNotMatch(text, /\.svc\b|\.cluster\.local\b|\.internal\b/, `a cluster DNS name in: ${text}`);
  assert.doesNotMatch(text, /pvc-[0-9a-f]{8}-|csi-vol-|0001-0009-/, `a volume's name in: ${text}`);
  assert.ok(text.length <= STUCK_QUOTE_MAX, `longer than ${STUCK_QUOTE_MAX}: ${text.length}`);
}

test('an Unschedulable condition is kept whole: it names no address', () => {
  const message = '0/1 nodes are available: 1 Insufficient cpu. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.';
  const quoted = quoteKubernetes('Unschedulable', message, agent);
  assert.equal(quoted, `Unschedulable: ${message}`);
  assertClean(quoted);
});

test('FailedAttachVolume: the PersistentVolume becomes "its volume", and nothing else changes', () => {
  const message = 'AttachVolume.Attach failed for volume "pvc-9b3c2e8f-1a4d-4c6e-8f2b-7d5e3a1c9b0f" : rpc error: code = DeadlineExceeded desc = context deadline exceeded';
  const quoted = quoteKubernetes('FailedAttachVolume', message, agent);
  assert.equal(quoted, 'FailedAttachVolume: AttachVolume.Attach failed for volume "its volume" : rpc error: code = DeadlineExceeded desc = context deadline exceeded');
  assertClean(quoted);
});

test('FailedMount: the monitors\' addresses, the RBD image and the volume go; the node goes', () => {
  const message = `MountVolume.MountDevice failed for volume "pvc-0f1e2d3c-4b5a-6978-8a9b-0c1d2e3f4a5b" : rpc error: code = Internal desc = rbd: map failed with error an error (exit status 22) occurred while running rbd args: [--id csi-rbd-node -m 10.0.0.3:6789,10.0.0.4:6789,[fd00::5]:6789 --keyfile=***stripped*** map orbit-sandboxes/csi-vol-5d1f0a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b], rbd error output: rbd: sysfs write failed on ${NODE}`;
  const quoted = quoteKubernetes('FailedMount', message, agent);
  assertClean(quoted);
  assert.match(quoted, /^FailedMount: MountVolume\.MountDevice failed for volume "its volume" : rpc error: code = Internal desc = rbd: map failed/);
  assert.match(quoted, /-m \[address\],\[address\],\[address\]/);
});

test('FailedCreatePodSandBox: the CNI\'s network addresses go', () => {
  const message = 'Failed to create pod sandbox: rpc error: code = Unknown desc = failed to setup network for sandbox "4f3a9c1e2b7d": plugin type="flannel" failed (add): failed to delegate add: failed to set bridge addr: "cni0" already has an IP address different from 10.42.0.1/24, and 2001:db8::1 is taken';
  const quoted = quoteKubernetes('FailedCreatePodSandBox', message, agent);
  assertClean(quoted);
  // The whole message is longer than a quote: its end is held to the cleaning itself.
  const cleaned = cleanKubernetesText(message, agent);
  assertClean(cleaned);
  assert.match(cleaned, /different from \[address\]\/24, and \[address\] is taken$/);
});

test('ErrImagePull from the deployment\'s registry: the image is orbit-sandbox, and the registry\'s address and URL go', () => {
  const message = `Failed to pull image "${DEFAULT_IMAGE}": rpc error: code = Unknown desc = failed to pull and unpack image "${DEFAULT_IMAGE}": failed to resolve reference "${DEFAULT_IMAGE}": failed to do request: Head "http://10.66.0.1:5000/v2/orbit-sandbox/manifests/${DIGEST}": dial tcp 10.66.0.1:5000: connect: connection refused`;
  const cleaned = cleanKubernetesText(message, orbitImage);
  assert.ok(cleaned.startsWith('Failed to pull image "orbit-sandbox": rpc error'), cleaned);
  assert.match(cleaned, /Head "\[address\]": dial tcp \[address\]: connect: connection refused$/);
  assertClean(quoteKubernetes('ErrImagePull', message, orbitImage));
});

test('ErrImagePull from a public registry: the agent\'s own reference is kept, as written and as containerd names it', () => {
  const message = `Failed to pull image "postgres@${PG_DIGEST}": rpc error: code = NotFound desc = failed to pull and unpack image "docker.io/library/postgres@${PG_DIGEST}": failed to resolve reference "docker.io/library/postgres@${PG_DIGEST}": docker.io/library/postgres@${PG_DIGEST}: not found`;
  const cleaned = cleanKubernetesText(message, agent);
  assert.equal(cleaned, message, 'nothing in it is the cluster\'s');
  const own: StuckReasonContext = { ...agent, imageRef: 'registry.example.com:5000/team/app:1.2' };
  assert.equal(cleanKubernetesText('Back-off pulling image "registry.example.com:5000/team/app:1.2"', own), 'Back-off pulling image "registry.example.com:5000/team/app:1.2"');
});

test('a cluster DNS name, a URL and a host:port go, and a time and a count stay', () => {
  const cleaned = cleanKubernetesText('Get "https://orbit-apiserver.orbit.svc.cluster.local:3000/healthz": dial tcp: lookup registry.internal on 10.43.0.10:53: no such host at 23:25:41 after 0/1 tries; vault.local:8200 refused', agent);
  assert.equal(cleaned, 'Get "[address]": dial tcp: lookup [address] on [address]: no such host at 23:25:41 after 0/1 tries; [address] refused');
});

test('a quote is at most 300 characters, cut at a space with "…", its white space made one space', () => {
  const words = Array.from({ length: 200 }, (_, i) => `word${i}`).join('\n\t ');
  const quoted = quoteKubernetes('FailedMount', words, agent);
  assert.ok(quoted.length <= STUCK_QUOTE_MAX, String(quoted.length));
  assert.ok(quoted.endsWith('…'));
  assert.doesNotMatch(quoted, /\s{2,}|\n|\t/);
  assert.match(quoted.slice(0, -1), /word\d+$/, 'cut at the last space, never inside a word');
  const thousand = quoteKubernetes(undefined, 'x '.repeat(500), agent);
  assert.ok(thousand.length <= STUCK_QUOTE_MAX && thousand.endsWith('…'));
});

test('a reason is quoted only when it is one word of letters of at most 64', () => {
  assert.equal(quoteKubernetes('ErrImagePull', 'm', agent), 'ErrImagePull: m');
  assert.equal(quoteKubernetes('not one word', 'm', agent), 'm');
  assert.equal(quoteKubernetes('A'.repeat(65), 'm', agent), 'm');
  assert.equal(quoteKubernetes('Unschedulable', '', agent), 'Unschedulable');
  assert.equal(quoteKubernetes(undefined, undefined, agent), '');
});

const pod = (over: Partial<Pod['spec']>, status: Pod['status']): Pod => ({ apiVersion: 'v1', kind: 'Pod', metadata: { name: 'p', uid: 'u-1' }, spec: over, status });

test('§16.12\'s order: not placed, a container waiting for a reason of its own, only being made, a container running', () => {
  assert.deepEqual(
    readStuckPod(pod({}, { phase: 'Pending', conditions: [{ type: 'PodScheduled', status: 'False', reason: 'SchedulingGated', message: 'Scheduling is blocked due to non-empty scheduling gates' }] }), agent),
    { kind: 'kubernetes', clause: 'its Pod was not placed on a node: Kubernetes said SchedulingGated: Scheduling is blocked due to non-empty scheduling gates' },
  );
  assert.deepEqual(readStuckPod(pod({}, undefined), agent), { kind: 'kubernetes', clause: 'its Pod was not placed on a node, and Kubernetes gave no reason' });
  assert.deepEqual(
    readStuckPod(pod({ nodeName: NODE }, {
      phase: 'Pending',
      initContainerStatuses: [{ name: 'orbit-init', state: { terminated: { exitCode: 0, reason: 'Completed' } } }],
      containerStatuses: [{ name: 'unpack', state: { waiting: { reason: 'ErrImagePull', message: `pulling on ${NODE} from 10.66.0.1:5000 failed` } } }],
    }), agent),
    { kind: 'kubernetes', clause: 'its unpack container did not start: Kubernetes said ErrImagePull: pulling on the node from [address] failed' },
  );
  assert.deepEqual(readStuckPod(pod({ nodeName: NODE }, { phase: 'Pending', containerStatuses: [{ name: 'sandbox', state: { waiting: { reason: 'ContainerCreating' } } }] }), agent), { kind: 'events', uid: 'u-1' });
  assert.deepEqual(readStuckPod(pod({ nodeName: NODE }, { phase: 'Pending' }), agent), { kind: 'events', uid: 'u-1' });
  assert.deepEqual(readStuckPod(pod({ nodeName: NODE }, { phase: 'Running', containerStatuses: [{ name: 'sandbox', state: { running: {} } }] }), agent), { kind: 'running' });
  // A Pod in phase Running whose statuses are not written yet has its containers made all the same: Orbit's own step.
  assert.deepEqual(readStuckPod(pod({ nodeName: NODE }, { phase: 'Running' }), agent), { kind: 'running' });
});

const event = (type: string, reason: string, message: string, times: Partial<KubeEvent>): KubeEvent => ({ metadata: { name: reason }, type, reason, message, ...times });

test('the latest warning, else the latest event of any type, by its series, last timestamp or event time', () => {
  const pulling = event('Normal', 'Pulling', 'Pulling image "postgres@sha256:0b7c"', { lastTimestamp: '2026-12-04T23:21:00Z' });
  const scheduled = event('Normal', 'Scheduled', `Successfully assigned orbit-cloud-sandboxes/p to ${NODE}`, { eventTime: '2026-12-04T23:20:00.000000Z' });
  const attach = event('Warning', 'FailedAttachVolume', 'AttachVolume.Attach failed for volume "pvc-9b3c2e8f-1a4d-4c6e-8f2b-7d5e3a1c9b0f" : timed out', { lastTimestamp: '2026-12-04T23:22:00Z' });
  const attachAgain = event('Warning', 'FailedMount', 'MountVolume.WaitForAttach failed', { lastTimestamp: '2026-12-04T23:21:30Z', series: { lastObservedTime: '2026-12-04T23:24:00Z' } });
  assert.equal(eventClause([pulling, scheduled], agent), 'its Pod was on a node and its containers had not started: Kubernetes\' latest event was Pulling: Pulling image "postgres@sha256:0b7c"');
  assert.equal(eventClause([pulling, attach], agent), 'its Pod was on a node and its containers had not started: Kubernetes\' latest warning was FailedAttachVolume: AttachVolume.Attach failed for volume "its volume" : timed out');
  assert.equal(eventClause([attach, attachAgain, pulling], agent), 'its Pod was on a node and its containers had not started: Kubernetes\' latest warning was FailedMount: MountVolume.WaitForAttach failed');
  assert.equal(eventClause([scheduled], agent), 'its Pod was on a node and its containers had not started: Kubernetes\' latest event was Scheduled: Successfully assigned orbit-cloud-sandboxes/p to the node');
  assert.equal(eventClause([], agent), 'its Pod was on a node and its containers had not started, and Kubernetes gave no reason');
  assert.equal(eventClause(null, agent), 'its Pod was on a node and its containers had not started, and Kubernetes gave no reason', 'a refused list says no reason');
});
