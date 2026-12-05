/**
 * A stuck Pod's failure quotes Kubernetes (docs/sandbox-design.md §16.12, S34; acceptance §16.10), over a real
 * PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, and a fake Kubernetes whose kubelet
 * a case scripts: a placed Pod's containers left waiting, and the events Kubernetes recorded about it.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-stuck-reason.pg.spec.ts
 *
 *   (1) a placed unpack Pod in ContainerCreating with a FailedAttachVolume warning fails at its deadline with
 *       "Kubernetes' latest warning was FailedAttachVolume: …", its volume named "its volume" and its node "the node";
 *   (2) the same for a run Pod in WAKING, whose sandbox keeps its volume;
 *   (3) an unpack container in ErrImagePull fails at the pull ceiling quoting ErrImagePull and its message: from the
 *       deployment's registry, the registry's address is taken out; from a public one, the agent's reference is kept;
 *   (4) a Pod with only a Pulling event quotes that event; one with no condition, status or event says Kubernetes gave
 *       no reason, and so does one whose events list is refused 403, without delay;
 *   (5) the failure is written the same by an apiserver that never stepped the row before;
 *   (6) a 1,000-character message is cut to 300 with "…";
 *   (7) no failure says "pulling its image" unless Kubernetes did, and none carries an IP address, a host:port, the
 *       node's name or a cluster DNS name.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ManagedSandbox, PrismaClient } from '@prisma/client';

import { POSTGRES } from '../test-support/sandbox-world';
import { QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import type { PersistentVolumeClaim, Pod } from './kube-client';
import { sandboxImagePullRef, sandboxUnpackPodName } from './managed-sandbox-pods';

const URL = process.env.COORDINATOR_PG_URL;
const NODE = 'wikova-sbx-03';
/** What the CSI driver says when a volume will not attach, as captured in the lab (2026-12-04). */
const attachFailed = (pv: string) =>
  `AttachVolume.Attach failed for volume "${pv}" : rpc error: code = DeadlineExceeded desc = context deadline exceeded`;
/** What a failure may never carry (§16.12): an IP address, a host:port, the node, a cluster DNS name. */
const ADDRESSES = /\b\d{1,3}(\.\d{1,3}){3}\b|[a-z0-9-]+\.[a-z0-9.-]+:\d+|wikova-sbx-03|\.svc\b|\.cluster\.local\b|registry\.invalid|pvc-[0-9a-f]{8}-/;

test('the sandbox lifecycle: a stuck Pod\'s failure quotes Kubernetes', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  /** Every failure written, held to (7) at the end. */
  const failures: string[] = [];

  /** A world whose Pods are placed on NODE and stay Pending until a case says otherwise. */
  const stuckWorld = async () => {
    const w = await queueWorld(db);
    w.cluster.podNode = NODE;
    w.cluster.podPhase = 'Pending';
    return w;
  };
  /** Step a create until its unpack Pod has been asked for. */
  const toUnpackPod = async (w: QueueWorld, id: string) => {
    await w.drive(id, 'UNPACKING');
    await w.lifecycle.advance(id);
    const pod = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
    assert.ok(pod, 'its unpack Pod was asked for');
    return pod;
  };
  /** The unpack Pod's init container (the volume's preparation) has ended, `ago` before now: the pull is next. */
  const initEnded = (w: QueueWorld, name: string, ago: number) => {
    w.cluster.mutate<Pod>('pods', name, (pod) => {
      pod.status = {
        ...pod.status,
        initContainerStatuses: [{ name: (pod.spec.initContainers as Array<{ name: string }>)[0].name, state: { terminated: { exitCode: 0, reason: 'Completed', finishedAt: new Date(w.clock.now.getTime() - ago).toISOString() } } }],
      } as Pod['status'];
    });
  };
  /** The row at its state's deadline, stepped once: its failure. */
  const atDeadline = async (w: QueueWorld, id: string, by: QueueWorld = w): Promise<ManagedSandbox> => {
    const row = await w.row(id);
    w.later(row.stateDeadlineAt!.getTime() - w.clock.now.getTime());
    await by.lifecycle.advance(id);
    const failed = await w.row(id);
    if (failed.failure) failures.push(failed.failure);
    return failed;
  };
  const pvOf = async (w: QueueWorld, id: string) => {
    const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', (await w.row(id)).pvcName);
    assert.ok(claim?.spec.volumeName, 'its claim is bound');
    return claim.spec.volumeName;
  };

  await t.test('(1) an unpack Pod whose volume will not attach: the latest warning, its volume and node taken out', async () => {
    const w = await stuckWorld();
    const a = await w.account();
    const made = await w.ask(a);
    const pod = await toUnpackPod(w, made.id);
    assert.equal(pod.spec.nodeName, NODE);
    w.cluster.holdContainers(pod.metadata.name, { reason: 'PodInitializing', init: true });
    const pv = await pvOf(w, made.id);
    w.cluster.addEvent(pod.metadata.name, { type: 'Normal', reason: 'Scheduled', message: `Successfully assigned orbit-cloud-sandboxes/${pod.metadata.name} to ${NODE}`, at: w.clock.now });
    w.cluster.addEvent(pod.metadata.name, { type: 'Warning', reason: 'FailedAttachVolume', message: attachFailed(pv), at: new Date(w.clock.now.getTime() + 60 * SECOND), host: NODE });
    // A later Normal event does not displace the warning.
    w.cluster.addEvent(pod.metadata.name, { type: 'Normal', reason: 'SuccessfulAttachVolume', message: 'something else', at: new Date(w.clock.now.getTime() + 30 * SECOND), series: new Date(w.clock.now.getTime() + 90 * SECOND) });
    const failed = await atDeadline(w, made.id);
    assert.equal(failed.state, 'FAILED');
    assert.match(failed.failure!, /^UNPACKING did not finish within its deadline of .+ for .+ of compressed image, at \d{4}-\d{2}-\d{2}T[\d:.]+Z: /);
    assert.ok(failed.failure!.endsWith(
      ': its Pod was on a node and its containers had not started: Kubernetes\' latest warning was FailedAttachVolume: '
      + 'AttachVolume.Attach failed for volume "its volume" : rpc error: code = DeadlineExceeded desc = context deadline exceeded.'), failed.failure!);
  });

  await t.test('(2) a run Pod in WAKING whose volume will not attach: the same words, and the sandbox keeps its volume', async () => {
    const w = await queueWorld(db);
    const k = await w.account();
    const asleep = await w.stopped(k, (await w.made(k)).id);
    w.cluster.podNode = NODE;
    w.cluster.podPhase = 'Pending';
    await w.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    for (let i = 0; i < 6 && !w.runPodOf(asleep.id); i += 1) await w.lifecycle.advance(asleep.id);
    const pod = w.runPodOf(asleep.id)!;
    assert.ok(pod);
    w.cluster.holdContainers(pod.metadata.name, { reason: 'ContainerCreating' });
    const pv = await pvOf(w, asleep.id);
    w.cluster.addEvent(pod.metadata.name, { type: 'Warning', reason: 'FailedAttachVolume', message: attachFailed(pv), at: w.clock.now, host: NODE, eventTime: true });
    const failed = await atDeadline(w, asleep.id);
    assert.equal(failed.state, 'FAILED');
    assert.match(failed.failure!, /^WAKING did not finish within its deadline of .+, at .+Z: its Pod was on a node and its containers had not started: Kubernetes' latest warning was FailedAttachVolume: AttachVolume\.Attach failed for volume "its volume" : rpc error/);
    assert.ok(failed.purgeAt, 'kept as a stopped sandbox is');
    await w.sweepNow();
    assert.ok(w.cluster.object('persistentvolumeclaims', failed.pvcName), 'its volume is kept');
  });

  await t.test('(3) ErrImagePull at the pull ceiling: the registry\'s address taken out, a public reference kept', async () => {
    const w = await stuckWorld();
    const a = await w.account();

    // The deployment's own registry: the default image.
    const own = await w.ask(a, { imageRef: w.sandbox.defaultImage.image });
    const ownPod = await toUnpackPod(w, own.id);
    const ownRow = await w.row(own.id);
    const ownRef = sandboxImagePullRef(ownRow.imageRef, ownRow.imageDigest!);
    w.cluster.holdContainers(ownPod.metadata.name, {
      reason: 'ErrImagePull',
      message: `failed to pull and unpack image "${ownRef}": failed to resolve reference "${ownRef}": failed to do request: Head "https://registry.invalid/v2/orbit-sandbox/manifests/${ownRow.imageDigest}": dial tcp 10.66.0.1:443: connect: connection refused`,
    });
    initEnded(w, ownPod.metadata.name, 0);
    await w.lifecycle.advance(own.id);
    assert.equal((await w.row(own.id)).state, 'UNPACKING', 'ErrImagePull may clear: only the ceiling ends it');
    w.later(5 * 60 * SECOND + SECOND);
    await w.lifecycle.advance(own.id);
    const ownFailed = await w.row(own.id);
    failures.push(ownFailed.failure ?? '');
    assert.equal(ownFailed.state, 'FAILED');
    assert.match(ownFailed.failure!, /^UNPACKING: its image was not pulled within 5 min \(its unpack container did not start: Kubernetes said ErrImagePull: failed to pull and unpack image "orbit-sandbox": failed to resolve reference "orbit-sandbox": failed to do request: Head "\[address\]": dial tcp \[address\]: connect: connection refused\)\.$/);

    // A public registry: the agent's own reference, as written and as containerd names it, is kept.
    const pub = await w.ask(a, { imageRef: 'postgres:17' });
    const pubPod = await toUnpackPod(w, pub.id);
    const pull = sandboxImagePullRef('postgres:17', POSTGRES.digest);
    w.cluster.holdContainers(pubPod.metadata.name, {
      reason: 'ErrImagePull',
      message: `failed to pull and unpack image "docker.io/library/${pull}": unexpected status from HEAD request to https://registry-1.docker.io/v2/library/postgres/manifests/${POSTGRES.digest}: 429 Too Many Requests`,
    });
    initEnded(w, pubPod.metadata.name, 5 * 60 * SECOND + SECOND);
    await w.lifecycle.advance(pub.id);
    const pubFailed = await w.row(pub.id);
    failures.push(pubFailed.failure ?? '');
    assert.equal(pubFailed.failure,
      `UNPACKING: its image was not pulled within 5 min (its unpack container did not start: Kubernetes said ErrImagePull: failed to pull and unpack image "docker.io/library/${pull}": unexpected status from HEAD request to [address]: 429 Too Many Requests).`);
  });

  await t.test('(4) only a Pulling event; nothing at all; events refused: each in its words, at once', async () => {
    const w = await stuckWorld();
    const a = await w.account();

    const pulling = await w.ask(a);
    const pod = await toUnpackPod(w, pulling.id);
    w.cluster.holdContainers(pod.metadata.name, { reason: 'ContainerCreating' });
    w.cluster.addEvent(pod.metadata.name, { type: 'Normal', reason: 'Pulling', message: `Pulling image "${sandboxImagePullRef('postgres:17', POSTGRES.digest)}"`, at: w.clock.now });
    const slow = await atDeadline(w, pulling.id);
    assert.ok(slow.failure!.endsWith(`: its Pod was on a node and its containers had not started: Kubernetes' latest event was Pulling: Pulling image "${sandboxImagePullRef('postgres:17', POSTGRES.digest)}".`), slow.failure!);

    // Nothing: a placed Pod with no status, and no event.
    const quiet = await w.ask(a);
    const quietPod = await toUnpackPod(w, quiet.id);
    w.cluster.mutate<Pod>('pods', quietPod.metadata.name, (p) => {
      p.status = undefined;
    });
    const none = await atDeadline(w, quiet.id);
    assert.ok(none.failure!.endsWith(': its Pod was on a node and its containers had not started, and Kubernetes gave no reason.'), none.failure!);

    // The events list refused: the same words, the error in the operator's log, and no wait.
    const v = await stuckWorld();
    const b = await v.account();
    const refused = await v.ask(b);
    const refusedPod = await toUnpackPod(v, refused.id);
    v.cluster.holdContainers(refusedPod.metadata.name, { reason: 'ContainerCreating' });
    v.cluster.addEvent(refusedPod.metadata.name, { type: 'Warning', reason: 'FailedMount', message: 'never read', at: v.clock.now });
    v.cluster.eventsRefused = true;
    const started = Date.now();
    const blind = await atDeadline(v, refused.id);
    assert.ok(Date.now() - started < 5_000, 'the failure is not delayed');
    assert.equal(blind.state, 'FAILED');
    assert.ok(blind.failure!.endsWith(': its Pod was on a node and its containers had not started, and Kubernetes gave no reason.'), blind.failure!);
    assert.ok(v.logs.some((line) => line.level === 'error' && /events could not be read/.test(line.message) && /forbidden/.test(line.message)));
  });

  await t.test('(5) an apiserver that never stepped the row writes the same failure', async () => {
    const w = await stuckWorld();
    const other = await queueWorld(db, { sameDeploymentAs: w });
    const a = await w.account();
    const pair = [await w.ask(a), await w.ask(a)];
    for (const made of pair) {
      const pod = await toUnpackPod(w, made.id);
      w.cluster.holdContainers(pod.metadata.name, { reason: 'ContainerCreating' });
      w.cluster.addEvent(pod.metadata.name, { type: 'Warning', reason: 'FailedMount', message: `MountVolume.MountDevice failed for volume "${await pvOf(w, made.id)}" : rpc error: code = Internal desc = rbd: map failed with error 10.66.0.21:6789 timed out`, at: w.clock.now, host: NODE });
    }
    // The first failed by the apiserver that stepped it, the second by one that never did.
    const words: string[] = [];
    for (const [index, made] of pair.entries()) {
      const failed = await atDeadline(w, made.id, index === 0 ? w : other);
      assert.equal(failed.state, 'FAILED');
      words.push(failed.failure!.replace(/^.*?at \S+Z: /, ''));
    }
    assert.equal(words[0], words[1]);
    assert.equal(words[0], 'its Pod was on a node and its containers had not started: Kubernetes\' latest warning was FailedMount: MountVolume.MountDevice failed for volume "its volume" : rpc error: code = Internal desc = rbd: map failed with error [address] timed out.');
  });

  await t.test('(6) a 1,000-character message is cut to 300 with "…"', async () => {
    const w = await stuckWorld();
    const a = await w.account();
    const made = await w.ask(a);
    const pod = await toUnpackPod(w, made.id);
    w.cluster.holdContainers(pod.metadata.name, { reason: 'CreateContainerError', message: Array.from({ length: 200 }, (_, i) => `word${i % 10}`).join(' ').slice(0, 1000), init: true });
    const failed = await atDeadline(w, made.id);
    const quoted = failed.failure!.replace(/^.*?Kubernetes said /, '').replace(/\.$/, '');
    assert.ok(quoted.startsWith('CreateContainerError: word0 word1'), quoted);
    assert.ok(quoted.endsWith('…'), quoted);
    assert.ok(quoted.length <= 300, `${quoted.length} characters`);
    assert.ok(failed.failure!.length < 600, 'the whole failure stays under 600');
  });

  await t.test('(7) no failure says "pulling its image" unless Kubernetes did, and none names an address', () => {
    assert.ok(failures.length >= 8, `${failures.length} failures`);
    for (const failure of failures) {
      if (!/Pulling image/.test(failure)) assert.doesNotMatch(failure, /pulling its image/i, failure);
      assert.doesNotMatch(failure, ADDRESSES, failure);
    }
  });
});
