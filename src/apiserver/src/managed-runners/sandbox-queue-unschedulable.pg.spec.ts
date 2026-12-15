/**
 * An unschedulable Pod is no room (docs/sandbox-design.md §16.11, S33; acceptance §16.10), over a real PostgreSQL that
 * `scripts/run-pg-spec.sh` migrates from empty, the real lifecycle, readiness and sweep, and a fake Kubernetes whose
 * scheduler a case scripts: a new Pod is left Pending on no node, `PodScheduled` False, until the case places it.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/sandbox-queue-unschedulable.pg.spec.ts
 *
 *   (1) the unpack Pod reported Unschedulable: at 10 s the row is still UNPACKING; at 30 s the Pod is deleted with its
 *       uid as precondition and the row is QUEUED from UNPACKING, cause SCHEDULER, its volume and reservation kept,
 *       one QUEUED line with that cause, one notice, and no pass made due; placed next time, it runs, and its
 *       QUEUE_ENDED line's wait counts the unscheduled 30 s;
 *   (2) the same for the run Pod in STARTING, and in WAKING, which keeps its volume and is not purged;
 *   (3) a Pod Unschedulable and placed at 20 s is never queued; a SchedulingGated Pod is not queued and fails at its
 *       deadline quoting Kubernetes;
 *   (4) a pass that finds a queued row's leftover Pod unschedulable deletes it and leaves the row queued; in one pass a
 *       SCHEDULER request given its Pod skips later requests no smaller, and not smaller ones;
 *   (5) two workers judging one Pod delete it once and move the row once; a worker killed between the delete and the
 *       move leaves a row that makes its Pod again;
 *   (6) cannot-fit stays the quota's rule: a lone unschedulable Pod again and again does not end the request, still
 *       QUEUED at 10 minutes; a lone quota refusal, then an unschedulable Pod, then a lone quota refusal 30 s later
 *       does not end it either, while two lone quota refusals 30 s apart do;
 *   (7) a canary Pod unschedulable for 30 s leaves readiness "waiting for room", and a create is queued;
 *   (8) no notice and no view names the cause.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { PrismaClient } from '@prisma/client';
import { uuidToBase62 } from '@orbit/shared';

import { QUEUE_MINUTE as MINUTE, QUEUE_SECOND as SECOND, queueSpecDatabase, queueWorld, type QueueWorld } from '../test-support/sandbox-queue-world';
import type { Pod } from './kube-client';
import { buildSandboxUnpackPod, sandboxPodOfName, sandboxRunPodName, sandboxUnpackPodName } from './managed-sandbox-pods';
import { sandboxView } from './sandbox-control';
import { SANDBOX_CANNOT_FIT_FAILURE, SANDBOX_QUEUE_PASS_EVERY_MS } from './sandbox-queue';

const URL = process.env.COORDINATOR_PG_URL;
const INSUFFICIENT = '0/1 nodes are available: 1 Insufficient cpu. preemption: 0/1 nodes are available: 1 No preemption victims found for incoming pod.';
const PASS = SANDBOX_QUEUE_PASS_EVERY_MS;

test('the sandbox queue: an unschedulable Pod is no room', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const db: PrismaClient = await queueSpecDatabase(t, URL!);
  /** Everything a session was told, and every view of a queued row, held to (8) at the end. */
  const said: string[] = [];

  /**
   * The scheduler finds no node for a sandbox's Pod: each new one is left unplaced from the moment it is made, or from
   * `ago` before. The canary's Pod (100m) still finds room, as it does on a node with less than a sandbox's core left,
   * unless `canary` says it has none either.
   */
  const noNode = (w: QueueWorld, reason = 'Unschedulable', message = INSUFFICIENT, ago = 0, canary = false) => {
    w.cluster.scheduler = {
      reason, message, since: () => new Date(w.clock.now.getTime() - ago),
      pods: (name) => canary || sandboxPodOfName(name)?.kind !== 'canary',
    };
  };
  const forSession = (sessionId: string) => ({ createdBySessionId: sessionId, runsForSessionId: sessionId });
  const toldTo = async (w: QueueWorld, sessionId: string, count: number): Promise<string[]> => {
    for (let i = 0; i < 100 && w.told.filter((notice) => notice.sessionId === sessionId).length < count; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const texts = w.told.filter((notice) => notice.sessionId === sessionId).map((notice) => notice.text);
    said.push(...texts);
    return texts;
  };
  /** The sandbox's QUEUED lines' causes. */
  const queuedLines = async (id: string) =>
    (await db.managedSandboxEvent.findMany({ where: { sandboxId: id, kind: 'QUEUED' } })).map((line) => line.queueCause);
  /** Step a create until its unpack Pod has been asked for. */
  const toUnpackPod = async (w: QueueWorld, id: string) => {
    await w.drive(id, 'UNPACKING');
    await w.lifecycle.advance(id);
    const pod = w.cluster.object<Pod>('pods', sandboxUnpackPodName(id));
    assert.ok(pod, 'its unpack Pod was asked for');
    return pod;
  };
  /** Step a create, with a scheduler that places Pods, to STARTING with its unpack Pod gone. */
  const toStarting = async (w: QueueWorld, id: string) => {
    await toUnpackPod(w, id);
    w.cluster.stopPod(sandboxUnpackPodName(id), 0);
    await w.drive(id, 'STARTING');
    for (let i = 0; i < 5 && w.cluster.object<Pod>('pods', sandboxUnpackPodName(id)); i += 1) await w.lifecycle.advance(id);
    assert.equal(w.cluster.object<Pod>('pods', sandboxUnpackPodName(id)), undefined);
  };
  /** Step a STARTING or WAKING row until its run Pod has been asked for. */
  const toRunPod = async (w: QueueWorld, id: string) => {
    for (let i = 0; i < 6 && !w.runPodOf(id); i += 1) await w.lifecycle.advance(id);
    const pod = w.runPodOf(id);
    assert.ok(pod, 'its run Pod was asked for');
    return pod;
  };
  /** The deletes of `name` the API server carried out: a pods watch's DELETED events. */
  const deletions = (w: QueueWorld, name: string) => {
    const seen: string[] = [];
    const watch = w.cluster.sandboxClient({ username: w.sandbox.context.username }).pods.watch({}, (event) => {
      if (event.type === 'DELETED' && event.object.metadata.name === name) seen.push(event.object.metadata.uid ?? '');
    });
    return { seen, stop: () => watch.stop() };
  };
  /** The uid each delete of a Pod was sent with. */
  const deleteUids = (w: QueueWorld) => {
    const sent: Array<{ name: string; uid: string | undefined }> = [];
    const del = w.kube.pods.delete;
    w.kube.pods.delete = async (name, options) => {
      sent.push({ name, uid: options?.uid });
      return del(name, options);
    };
    return sent;
  };

  await t.test('(1) the unpack Pod: queued at 30 s, placed later, and the wait counts the unscheduled time', async () => {
    const w = await queueWorld(db);
    const a = await w.account();
    const s = await w.session(a);
    const deletes = deleteUids(w);
    noNode(w);
    const asked = await w.ask(a, forSession(s));
    const pod = await toUnpackPod(w, asked.id);
    assert.equal(pod.spec.nodeName, undefined, 'the scheduler left it on no node');
    const watch = deletions(w, pod.metadata.name);
    const reserved = await w.row(asked.id);

    w.later(10 * SECOND);
    await w.lifecycle.advance(asked.id);
    assert.equal((await w.row(asked.id)).state, 'UNPACKING', 'at 10 s it is still UNPACKING');
    assert.ok(w.cluster.object<Pod>('pods', pod.metadata.name));

    w.later(20 * SECOND);
    assert.equal(await w.lifecycle.advance(asked.id), false);
    const queued = await w.row(asked.id);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.queueCause, queued.stateDeadlineAt, queued.queueEmptyRefusedAt],
      ['QUEUED', 'UNPACKING', 'SCHEDULER', null, null]);
    assert.deepEqual([queued.reservedCpu, queued.reservedPods, queued.reservedDiskGiB], [reserved.reservedCpu, reserved.reservedPods, reserved.reservedDiskGiB], 'its reservation is kept');
    assert.ok(w.cluster.object('persistentvolumeclaims', queued.pvcName), 'and its volume');
    assert.equal(w.cluster.object<Pod>('pods', pod.metadata.name), undefined, 'its Pod is deleted');
    assert.deepEqual(watch.seen, [pod.metadata.uid]);
    assert.deepEqual(deletes.filter((d) => d.name === pod.metadata.name).map((d) => d.uid), [pod.metadata.uid], 'with its uid as precondition');
    assert.deepEqual(await queuedLines(asked.id), ['SCHEDULER'], 'one QUEUED line, with its cause');
    assert.equal((await toldTo(w, s, 1)).length, 1, 'one notice');
    assert.match(said.at(-1)!, new RegExp(`^Sandbox ${uuidToBase62(asked.id)} is queued: Orbit Cloud has no room for it right now\\. Position 1\\.`));
    assert.ok(w.logs.some((line) => line.level === 'warn' && line.message.includes(INSUFFICIENT)), "the scheduler's message goes to the operator's log");
    // Nothing made a pass due: the queue's row was made by this entry with the usual first pass, 30 s on.
    assert.equal((await w.queueRow())?.retryAt.getTime(), w.clock.now.getTime() + PASS, 'the requeue sets no earlier retryAt');
    const view = sandboxView(queued, 1);
    assert.equal(view.state, 'QUEUED');
    assert.equal(Object.keys(view).some((key) => /cause/i.test(key)), false, 'no view names the cause');
    said.push(JSON.stringify(view));

    // The scheduler has room next time: the pass gives it its Pod, it is placed, and it runs.
    w.cluster.scheduler = null;
    w.later(PASS);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [asked.id]);
    const ran = await w.settle(asked.id);
    assert.deepEqual([ran.state, ran.queueCause, ran.queuedMs], ['RUNNING', null, 30 * SECOND + PASS]);
    assert.deepEqual((await w.history(asked.id)).filter((line) => line.startsWith('QUEUE')), ['QUEUED', `QUEUE_ENDED STARTED ${30 * SECOND + PASS}`]);
    assert.equal((await toldTo(w, s, 2)).length, 2);
    watch.stop();
  });

  await t.test('(2) the run Pod: in STARTING, and in WAKING, which keeps its volume', async () => {
    const w = await queueWorld(db);
    const a = await w.account();

    // STARTING.
    const starting = await w.ask(a);
    await toStarting(w, starting.id);
    noNode(w);
    const runPod = await toRunPod(w, starting.id);
    assert.equal(runPod.spec.nodeName, undefined);
    w.later(30 * SECOND);
    await w.lifecycle.advance(starting.id);
    const queued = await w.row(starting.id);
    assert.deepEqual([queued.state, queued.queuedFrom, queued.queueCause], ['QUEUED', 'STARTING', 'SCHEDULER']);
    assert.equal(w.runPodOf(starting.id), undefined, 'its run Pod is deleted');
    assert.ok(w.cluster.object('persistentvolumeclaims', queued.pvcName));
    assert.deepEqual(await queuedLines(starting.id), ['SCHEDULER']);

    w.cluster.scheduler = null;
    w.later(PASS);
    assert.deepEqual((await w.lifecycle.queuePass()).moved, [starting.id]);
    assert.equal((await w.settle(starting.id)).state, 'RUNNING');

    // WAKING, on a deployment of its own: a stopped sandbox's wake, whose run Pod the scheduler cannot place.
    const v = await queueWorld(db);
    const k = await v.account();
    const asleep = await v.stopped(k, (await v.made(k)).id);
    noNode(v);
    const waking = await v.lifecycle.wake({ accountId: k, sandboxId: asleep.id, runsForSessionId: null });
    assert.equal(waking.state, 'WAKING');
    await toRunPod(v, asleep.id);
    v.later(30 * SECOND);
    await v.lifecycle.advance(asleep.id);
    const wakeQueued = await v.row(asleep.id);
    assert.deepEqual([wakeQueued.state, wakeQueued.queuedFrom, wakeQueued.queueCause], ['QUEUED', 'WAKING', 'SCHEDULER']);
    assert.notEqual(wakeQueued.state, 'PURGED');
    assert.ok(v.cluster.object('persistentvolumeclaims', wakeQueued.pvcName), 'a wake keeps its volume');
    assert.deepEqual(await queuedLines(asleep.id), ['SCHEDULER']);
    v.cluster.scheduler = null;
    v.later(PASS);
    assert.deepEqual((await v.lifecycle.queuePass()).moved, [asleep.id]);
    const woken = await v.settle(asleep.id);
    assert.deepEqual([woken.state, woken.queuedMs], ['RUNNING', 30 * SECOND + PASS]);
  });

  await t.test('(3) placed at 20 s, never queued; SchedulingGated, not queued and failed at its deadline in Kubernetes\' words', async () => {
    const w = await queueWorld(db);
    const a = await w.account();
    noNode(w);
    const placed = await w.ask(a);
    const pod = await toUnpackPod(w, placed.id);
    w.later(20 * SECOND);
    await w.lifecycle.advance(placed.id);
    w.cluster.place(pod.metadata.name);
    w.later(15 * SECOND);
    await w.lifecycle.advance(placed.id);
    assert.equal((await w.row(placed.id)).state, 'UNPACKING');
    w.cluster.scheduler = null;
    assert.equal((await w.settle(placed.id)).state, 'RUNNING');
    assert.deepEqual(await queuedLines(placed.id), [], 'never queued');

    noNode(w, 'SchedulingGated', 'Scheduling is blocked due to non-empty scheduling gates');
    const gated = await w.ask(a);
    await toUnpackPod(w, gated.id);
    w.later(30 * SECOND);
    await w.lifecycle.advance(gated.id);
    const waiting = await w.row(gated.id);
    assert.equal(waiting.state, 'UNPACKING', 'only Unschedulable is no room');
    w.later(waiting.stateDeadlineAt!.getTime() - w.clock.now.getTime());
    await w.lifecycle.advance(gated.id);
    const failed = await w.row(gated.id);
    assert.equal(failed.state, 'FAILED');
    assert.match(failed.failure!, /^UNPACKING did not finish within its deadline of .+: its Pod was not placed on a node: Kubernetes said SchedulingGated: Scheduling is blocked due to non-empty scheduling gates\.$/);
    assert.deepEqual(await queuedLines(gated.id), []);
  });

  await t.test('(4) a pass: a leftover unschedulable Pod is deleted and the row stays queued; a SCHEDULER request given its Pod skips the no smaller', async () => {
    const w = await queueWorld(db);
    const [a, b, c] = [await w.account(), await w.account(), await w.account()];
    noNode(w);
    // Three creates, each with its unpack Pod unplaced, then each queued by the scheduler.
    const first = await w.ask(a);
    await toUnpackPod(w, first.id);
    w.later(SECOND);
    const second = await w.ask(b);
    await toUnpackPod(w, second.id);
    w.later(SECOND);
    const small = await w.ask(c, { cpuMillis: 500 });
    await toUnpackPod(w, small.id);
    w.later(30 * SECOND);
    for (const id of [first.id, second.id, small.id]) await w.lifecycle.advance(id);
    assert.deepEqual(await w.states(first.id, second.id, small.id), ['QUEUED', 'QUEUED', 'QUEUED']);

    // The skip: the first is given its Pod and presumed refused again, so the second, no smaller, is not tried; the
    // smaller one is.
    w.later(PASS);
    const pass = await w.lifecycle.queuePass();
    assert.deepEqual([pass.tried, pass.moved], [[first.id, small.id], [first.id, small.id]]);
    assert.deepEqual(await w.states(first.id, second.id, small.id), ['UNPACKING', 'QUEUED', 'UNPACKING']);

    // The handover: the second's unpack Pod made by an apiserver that stopped before it moved the row. Unschedulable for
    // 30 s, the pass deletes it and the row stays queued.
    const row = await w.row(second.id);
    const leftover = await w.kube.pods.create(buildSandboxUnpackPod(row, w.sandbox));
    const watch = deletions(w, leftover.metadata.name);
    w.later(30 * SECOND);
    const next = await w.lifecycle.queuePass();
    assert.ok(next.tried.includes(second.id));
    assert.equal(next.moved.includes(second.id), false);
    const kept = await w.row(second.id);
    assert.deepEqual([kept.state, kept.queueCause, kept.queueEmptyRefusedAt], ['QUEUED', 'SCHEDULER', null]);
    assert.deepEqual(watch.seen, [leftover.metadata.uid], 'its leftover Pod is deleted');
    assert.ok(w.logs.some((line) => line.level === 'warn' && line.message.includes(`sandbox ${second.id}`) && line.message.includes(INSUFFICIENT)));
    watch.stop();
  });

  await t.test('(5) two workers delete the Pod once and move the row once; killed between, the row makes its Pod again', async () => {
    const w = await queueWorld(db);
    const other = await queueWorld(db, { sameDeploymentAs: w });
    const a = await w.account();
    const s = await w.session(a);
    noNode(w);
    const asked = await w.ask(a, forSession(s));
    const pod = await toUnpackPod(w, asked.id);
    const watch = deletions(w, pod.metadata.name);
    // The first worker's delete waits until the second has read the same Pod: both judge it.
    let secondRead!: () => void;
    const read = new Promise<void>((resolve) => { secondRead = resolve; });
    const get = other.kube.pods.get;
    other.kube.pods.get = async (name) => {
      const found = await get(name);
      if (name === pod.metadata.name) secondRead();
      return found;
    };
    const del = w.kube.pods.delete;
    w.kube.pods.delete = async (name, options) => {
      if (name === pod.metadata.name) await read;
      return del(name, options);
    };
    w.later(30 * SECOND);
    await Promise.all([w.lifecycle.advance(asked.id), other.lifecycle.advance(asked.id)]);
    other.kube.pods.get = get;
    w.kube.pods.delete = del;
    assert.deepEqual(watch.seen, [pod.metadata.uid], 'deleted once');
    assert.equal((await w.row(asked.id)).state, 'QUEUED');
    assert.deepEqual(await queuedLines(asked.id), ['SCHEDULER'], 'moved once');
    for (let i = 0; i < 100 && [...w.told, ...other.told].filter((notice) => notice.sessionId === s).length < 1; i += 1) await new Promise((resolve) => setTimeout(resolve, 20));
    await new Promise((resolve) => setTimeout(resolve, 50));
    const told = [...w.told, ...other.told].filter((notice) => notice.sessionId === s).map((notice) => notice.text);
    said.push(...told);
    assert.equal(told.length, 1, 'told once');
    watch.stop();

    // Killed between the delete and the move: the Pod is gone and the row is still UNPACKING. Its next step asks for
    // the Pod again.
    const b = await w.account();
    const killed = await w.ask(b, { cpuMillis: 500 });
    const gone = await toUnpackPod(w, killed.id);
    w.later(30 * SECOND);
    await w.cluster.deletePod(gone.metadata.name, { uid: gone.metadata.uid });
    await w.lifecycle.advance(killed.id);
    const again = w.cluster.object<Pod>('pods', gone.metadata.name);
    assert.ok(again && again.metadata.uid !== gone.metadata.uid, 'a new Pod');
    assert.equal((await w.row(killed.id)).state, 'UNPACKING');
  });

  await t.test('(6) cannot fit is the quota\'s rule alone', async () => {
    // A lone unschedulable Pod, again and again: still queued at 10 minutes.
    const w = await queueWorld(db);
    const a = await w.account();
    noNode(w);
    const lone = await w.ask(a);
    await toUnpackPod(w, lone.id);
    w.later(30 * SECOND);
    await w.lifecycle.advance(lone.id);
    assert.equal((await w.row(lone.id)).state, 'QUEUED');
    for (let i = 0; i < 10; i += 1) {
      w.later(PASS);
      await w.lifecycle.queuePass();
      assert.equal((await w.row(lone.id)).state, 'UNPACKING', 'given its Pod');
      w.later(30 * SECOND);
      await w.lifecycle.advance(lone.id);
      assert.deepEqual([(await w.row(lone.id)).state, (await w.row(lone.id)).queueEmptyRefusedAt], ['QUEUED', null]);
    }
    const tenMinutes = await w.row(lone.id);
    assert.ok(w.clock.now.getTime() - tenMinutes.requestedAt.getTime() >= 10 * MINUTE, 'ten minutes on');
    assert.deepEqual([tenMinutes.state, tenMinutes.failure], ['QUEUED', null]);
    assert.deepEqual(await queuedLines(lone.id), ['SCHEDULER']);

    // A lone quota refusal, then an unschedulable Pod, then a lone quota refusal 30 s later: not ended.
    const q = await queueWorld(db);
    const b = await q.account();
    q.quota({ 'requests.cpu': '1333m' });
    const mixed = await q.made(b, { cpuMillis: 4000 });
    assert.equal(mixed.state, 'QUEUED');
    assert.ok(mixed.queueEmptyRefusedAt, 'a lone quota refusal');
    q.quota(null);
    noNode(q);
    q.later(PASS);
    await q.lifecycle.queuePass();
    q.later(30 * SECOND);
    await q.lifecycle.advance(mixed.id);
    assert.deepEqual([(await q.row(mixed.id)).state, (await q.row(mixed.id)).queueCause, (await q.row(mixed.id)).queueEmptyRefusedAt], ['QUEUED', 'SCHEDULER', null]);
    q.cluster.scheduler = null;
    q.quota({ 'requests.cpu': '1333m' });
    q.later(PASS);
    await q.lifecycle.queuePass();
    const refused = await q.row(mixed.id);
    assert.deepEqual([refused.state, refused.queueCause, refused.queueEmptyRefusedAt?.getTime()], ['QUEUED', 'QUOTA', q.clock.now.getTime()], 'the first of two again');
    // Two lone quota refusals 30 s apart still end it.
    q.later(PASS);
    await q.lifecycle.queuePass();
    const ended = await q.row(mixed.id);
    assert.deepEqual([ended.state, ended.failure], ['FAILED', SANDBOX_CANNOT_FIT_FAILURE]);
  });

  await t.test('(7) a canary Pod unschedulable for 30 s is waiting for room, and a create is queued', async () => {
    const w = await queueWorld(db);
    const a = await w.account();
    const canaries = w.canary.pods.length;
    const made = w.cluster.calls.length;
    noNode(w, 'Unschedulable', INSUFFICIENT, 30 * SECOND, true);
    w.later(10 * MINUTE);
    const logged = w.logs.length;
    await w.sweepNow();
    const canaryPods = w.cluster.calls.slice(made).filter((call) => call.op === 'create' && call.kind === 'pods' && sandboxPodOfName(call.name)?.kind === 'canary');
    assert.equal(canaryPods.length, 1, 'its Pod was asked for');
    assert.equal(w.cluster.object('pods', canaryPods[0].name!), undefined, 'and deleted');
    assert.equal(w.canary.pods.length, canaries, 'it never ran');
    assert.equal(w.readiness!.waitingForRoom(), true);
    assert.equal(await w.readiness!.refusal(), null, 'nothing was disproved');
    const since = w.logs.slice(logged);
    assert.deepEqual(since.filter((line) => line.level === 'error' || /SANDBOX_NETWORK_UNPROVEN/.test(line.message)), [], 'nothing a failure logs');
    assert.ok(since.some((line) => line.level === 'warn' && line.message.includes(INSUFFICIENT)));
    const create = await w.ask(a);
    assert.equal(create.state, 'QUEUED', 'a create is queued, not refused');
  });

  await t.test('(8) no notice and no view names the cause', () => {
    assert.ok(said.length >= 4, `${said.length} notices and views`);
    for (const text of said) assert.doesNotMatch(text, /schedul|Insufficient|node|cause|SCHEDULER/i, text);
  });
});
