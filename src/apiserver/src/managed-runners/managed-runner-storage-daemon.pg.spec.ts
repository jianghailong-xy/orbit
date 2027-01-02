/**
 * The single-writer gate for a direct-attached volume (docs/managed-runner-design.md, "Direct-attached
 * volumes: proof that the old storage daemon is gone"): a VM-shaped runner's generation is retired only once
 * the record of the storage daemon that served it says that daemon stopped, or an operator's receipt covers it.
 * The manager runs against the in-memory cluster of `test-support/fake-kube-client.ts` and a real PostgreSQL;
 * the `blk.orbit.dev` node plugin's records are written by the test. No cluster or Ceph is involved.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-storage-daemon.pg.spec.ts
 *
 *   (1) after an observed stop, on a restart and on the way to sleep: every record but the STOPPED one of that
 *       daemon, bound to that predecessor, holds the gate with its cause shown. Each differs from the record that
 *       passes at the end in the one thing it names;
 *   (2) a Pod that ended unobserved is not proven stopped by the record: it takes a receipt, which has to cover
 *       the daemon the record's start part names;
 *   (3) the same receipts stand in for a record that stays NOT_STOPPED after an observed stop;
 *   (4) the shape that counts is the retired generation's, whatever is selected for the next one;
 *   (5) an operator's switch to a restored volume waits for that daemon too, and with no stop observed takes only a
 *       receipt that covers it;
 *   (6) a generation with no usable record — missing, malformed, or bound to something else — waits too, saying which
 *       receipt releases it: the power-off of the node its Pod ran on, and no other receipt;
 *   (7) a VM Pod whose volume does not mount: the reason is on the mapping while it waits; once its daemon's record is
 *       sealed STOPPED the Pod is deleted and the next generation starts, within the attempts and the backoff; a record
 *       the plugin left NOT_STOPPED while Ceph was away ends no wait until the plugin itself seals it;
 *   (8) a NODE_REBOOT receipt never stands in for the daemon of a VM generation; for a runc one it works;
 *   and nowhere does the manager write a record or a receipt.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test, type TestContext } from 'node:test';

import type { ManagedRunner } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { TEST_VM_CONFIG } from '../test-support/managed-runner-profile.fixture';
import { IDLE, managedRunnerWorld } from '../test-support/managed-runner-world';
import type { ConfigMap, PersistentVolume, PersistentVolumeClaim, Pod, Secret } from './kube-client';
import { FENCING_RECEIPT_KIND } from './managed-runner-fencing';
import {
  GENERATION_ANNOTATION,
  isManagedVmPod,
  managedFencingReceiptName,
  managedPodName,
  managedSecretName,
  managedVmSecretName,
  storageDaemonRecordName,
} from './managed-runner-resources';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import { ManagedRunnerSizeAdminController } from './managed-runner-size-admin.controller';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;
const WAIT = 'STORAGE_DAEMON_NOT_STOPPED';
type Change = (value: any) => void;

const stagedChecks = (r: any): string[] => {
  const d = r.start.daemon;
  const image = [r.start.image.pool, r.start.image.namespace, r.start.image.name].filter((part) => part).join('/');
  return [
    `unit ${d.unit} is not active`,
    `pid ${d.pid} (started ${d.startedAt}) is gone`,
    `no process on ${r.start.node.name} serves ${image}`,
    `unit ${d.unit} cgroup is empty`,
    r.stop.proof === 'BEFORE_RBD_OPEN' ? `QSD has no RBD block node and never exported ${image}` : `ceph lists no watcher on ${image}`,
  ];
};

/** Every way a record falls short, as a change to the one that passes, and the cause the mapping then shows. */
const HELD: Array<[label: string, change: Change, cause: RegExp]> = [
  ['the daemon still running', (r) => void (r.stop = null), /not judged stopped yet/],
  ['NOT_STOPPED', (r) => void (r.stop = { verdict: 'NOT_STOPPED', judgedAt: r.stop.judgedAt, daemon: r.stop.daemon, holders: ['unit orbit-blk-x.service is active', 'ceph watcher 192.0.2.10:0/7'] }),
    /NOT_STOPPED: unit orbit-blk-x\.service is active, ceph watcher 192\.0\.2\.10:0\/7/],
  // Unbound, each bound field in turn.
  ['another runner', (r) => void (r.start.runner = randomUUID()), /start\.runner is /],
  ['another generation', (r) => void (r.start.generation = 2), /start\.generation is 2, not the recorded 1/],
  ['the generation as a string', (r) => void (r.start.generation = '1'), /start\.generation is "1"/],
  ['another Pod name', (r) => void (r.start.pod.name = 'mr-pool-init-x'), /start\.pod\.name is /],
  ['another Pod UID', (r) => void (r.start.pod.uid = randomUUID()), /start\.pod\.uid is /],
  ['another node', (r) => void (r.start.node.name = 'node-b'), /start\.node\.name is "node-b"/],
  ['no node UID', (r) => void delete r.start.node.uid, /start\.node\.uid must be/],
  ['another PVC UID', (r) => void (r.start.pvcUid = randomUUID()), /start\.pvcUid is /],
  ['another volume handle', (r) => void (r.start.volumeHandle = 'other'), /start\.volumeHandle is "other"/],
  ['another RBD pool', (r) => void (r.start.image.pool = 'other'), /start\.image\.pool is "other", not the PV's/],
  ['another RBD namespace', (r) => void (r.start.image.namespace = 'other'), /start\.image\.namespace is "other", not the PV's/],
  ['another RBD image', (r) => void (r.start.image.name = 'csi-vol-other'), /start\.image\.name is "csi-vol-other", not the PV's/],
  // Its stop part judged another daemon.
  ['another invocation judged', (r) => void (r.stop.daemon.invocationId = 'f'.repeat(32)), /stop\.daemon\.invocationId is "f+", not the start part's/],
  ['another client address judged', (r) => void (r.stop.daemon.watcher.address = '192.0.2.99:0/1'), /stop\.daemon\.watcher\.address is "192\.0\.2\.99:0\/1"/],
  ['another client nonce judged', (r) => void (r.stop.daemon.watcher.nonce = '1'), /stop\.daemon\.watcher\.nonce is "1"/],
  ['no daemon judged', (r) => void delete r.stop.daemon, /stop\.daemon\.invocationId is undefined/],
  ['no daemon started', (r) => { delete r.start.daemon; delete r.stop.daemon; }, /its start part names no daemon/],
  // Malformed.
  ['another version', (r) => void (r.version = 2), /version must be 1/],
  ['no start part', (r) => void delete r.start, /start\.runner is undefined/],
  ['an unknown verdict', (r) => void (r.stop.verdict = 'stopped'), /stop\.verdict must be/],
  ['a nonce as a number', (r) => void (r.start.daemon.watcher.nonce = r.stop.daemon.watcher.nonce = 18446744069414584321), /start\.daemon\.watcher\.nonce must be a non-empty string/],
  ['no time of judgement', (r) => void delete r.stop.judgedAt, /stop\.judgedAt must be/],
  ['STOPPED and still naming a holder', (r) => void (r.stop.holders = ['pid 4242']), /STOPPED, yet stop\.holders is \["pid 4242"\]/],
];

test('storage daemon stop record: a direct-attached generation is retired only once its own daemon is proven stopped', {
  skip: !URL, timeout: 600_000,
}, async (t) => {
  assertCoordinatorPgUrlIsIsolated(URL);
  const sql = new Client({ connectionString: URL });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db = prismaClientFor(URL!);
  t.after(async () => { await db.$disconnect(); await sql.end(); });

  /** A READY runner on a cluster of its own, VM-shaped unless said; from here on the test plays the node plugin. */
  async function pilot(vm = true) {
    const w = managedRunnerWorld(db, { files: true });
    w.profile.runner.vm = { ...TEST_VM_CONFIG };
    w.profile.capacity.compute!.kvmSlots = 4;
    await w.runtime.worker.stop();
    const controller = new ManagedRunnerSizeAdminController(w.prisma, w.runtime, new ManagedRunnerService(w.prisma, { enabled: true, problem: null }, w.runtime));
    const adminId = await w.makeUser('admin');
    const ownerId = await w.makeUser('pilot');
    const select = (enabled: boolean) => controller.setVmShape({ ownerId: adminId, actorId: adminId, email: 'admin@example.invalid' }, ownerId, { enabled });
    await w.service.ensure(ownerId, `ensure-${ownerId}`);
    if (vm) await select(true);
    assert.equal((await w.drive(ownerId)).at(-1), 'READY');
    w.cluster.blkPlugin = false;
    const mapping = await w.mappingOf(ownerId);
    const podName = managedPodName(mapping.runnerId);
    const recordName = storageDaemonRecordName(mapping.runnerId, mapping.generation);
    const started = w.cluster.object<ConfigMap>('daemonrecords', recordName)?.data!['daemon.json'];
    assert.equal(started !== undefined, vm, 'the node plugin records a daemon for the VM shape alone');

    /** The generation's record as the plugin ends it, STOPPED, with `change` made to it. */
    const stoppedRecord = (change: Change = () => undefined) => {
      const record = JSON.parse(started!);
      record.stop = { verdict: 'STOPPED', judgedAt: w.now().toISOString(), daemon: structuredClone(record.start.daemon), checks: ['unit', 'pid', 'process', 'watcher'] };
      change(record);
      return record;
    };
    const plant = (kind: 'daemonrecords' | 'configmaps', name: string, data?: Record<string, string>) => {
      w.cluster.remove(kind, name);
      if (data) w.cluster.plant<ConfigMap>(kind, { apiVersion: 'v1', kind: 'ConfigMap', metadata: { name }, data });
    };
    const writeRecord = (record: unknown) => plant('daemonrecords', recordName, { 'daemon.json': JSON.stringify(record) });
    const removeRecord = () => plant('daemonrecords', recordName);
    const leaveReceipt = (receipt: unknown) => plant('configmaps', managedFencingReceiptName(mapping.runnerId), { 'receipt.json': JSON.stringify(receipt) });

    /** The kubelet reports the Pod stopped, and the manager goes as far as the gate lets it. */
    const crash = async () => {
      w.cluster.stopPod(podName, 1);
      assert.equal(await w.primary.reconcile(mapping.id), 'BACKOFF');
      w.clock.ms = (await w.mappingOf(ownerId)).nextAttemptAt!.getTime() + 1;
      await w.primary.reconcile(mapping.id);
      assert.equal(w.cluster.object('pods', podName), undefined, 'the stopped Pod is removed');
    };

    /** The gate is still shut: passes, another replica, an hour and the owner's retry change nothing. */
    const held = async (outcome: string, code: string, cause: RegExp, label: string) => {
      for (const replica of [w.primary, w.manager('replica-b'), w.primary]) {
        assert.equal(await replica.reconcile(mapping.id), outcome, label);
        w.advance(3600_000);
      }
      const now = await w.mappingOf(ownerId);
      const said = now.lastError as { code: string; detail: string };
      assert.equal(said.code, code, `${label}: ${JSON.stringify(said)}`);
      assert.match(said.detail, cause, label);
      assert.deepEqual([now.generation, now.podUid, now.pvcUid], [mapping.generation, mapping.podUid, mapping.pvcUid], `${label}: the predecessor stays recorded`);
      assert.equal(w.cluster.calls.filter((c) => c.op === 'create' && c.kind === 'pods').length, 1, `${label}: no other Pod`);
      const secret = w.cluster.object<Secret>('secrets', vm ? managedVmSecretName(mapping.runnerId, mapping.generation) : managedSecretName(mapping.runnerId))!;
      assert.equal(secret.metadata.annotations![GENERATION_ANNOTATION], String(mapping.generation), `${label}: no credential for another generation`);
      assert.equal((await w.service.status(ownerId)).actions.canRetry, false, `${label}: nothing for the owner to retry`);
      await assert.rejects(w.service.retry(ownerId, randomUUID(), now.revision), (e: any) => e.getStatus() === 409, label);
      return now;
    };

    /** The gate opened: the next generation runs on the same volume, retired on `now`'s proof. */
    const replaced = async () => {
      w.cluster.blkPlugin = true;
      assert.equal((await w.drive(ownerId)).at(-1), 'READY');
      const now = await w.mappingOf(ownerId);
      assert.deepEqual([now.generation, now.pvcUid], [mapping.generation + 1, mapping.pvcUid]);
      assert.equal(w.cluster.calls.filter((c) => c.op === 'create' && c.kind === 'pods').length, 2);
      return now;
    };
    const readOnly = () => {
      const ops = new Set(w.cluster.calls.filter((c) => c.kind === 'daemonrecords' || c.kind === 'configmaps').map((c) => c.op));
      assert.deepEqual([...ops].filter((op) => op !== 'get'), [], 'the manager only reads records and receipts');
    };
    // What a receipt names: the record's start part, or for a runc generation, which has none, its node and its PV's image.
    const attributes = [...w.cluster.persistentVolumes.values()].find((pv: PersistentVolume) => pv.metadata.uid === mapping.pvUid)!.spec.csi!.volumeAttributes!;
    const start = started ? JSON.parse(started).start : { node: { name: 'node-a', uid: 'node-a-uid' }, image: { pool: attributes.pool, name: attributes.imageName } };
    return { w, ownerId, mapping, podName, select, start, stoppedRecord, writeRecord, removeRecord, plantRaw: (data: Record<string, string>) => plant('daemonrecords', recordName, data), leaveReceipt, crash, held, replaced, readOnly };
  }
  type Pilot = Awaited<ReturnType<typeof pilot>>;
  const run = (name: string, body: (t: TestContext) => Promise<void>) => t.test(name, body);

  /** Every record that does not pass, against one waiting runner, and last the one that does. */
  async function everyRecord(p: Pilot, outcome: string) {
    p.removeRecord();
    await p.held(outcome, WAIT, /^daemon record blk-\S+-1: missing; released by a receipt in ConfigMap mr-fence-\S+: NODE_POWER_OFF of node node-a for generation 1$/, 'missing');
    for (const [label, change, cause] of HELD) {
      p.writeRecord(p.stoppedRecord(change));
      await p.held(outcome, WAIT, cause, label);
    }
    for (const [label, data] of [
      ['not JSON', { 'daemon.json': '{"version":1,' }], ['no daemon.json', { 'other.json': '{}' }],
      ['null', { 'daemon.json': 'null' }], ['a list', { 'daemon.json': '[]' }],
    ] as Array<[string, Record<string, string>]>) {
      p.plantRaw(data);
      await p.held(outcome, WAIT, /missing or not JSON|start\.runner is undefined/, label);
    }
    p.writeRecord(p.stoppedRecord());
  }

  type Method = 'NODE_POWER_OFF' | 'STORAGE_FENCE' | 'NODE_REBOOT';
  const RESULT = { NODE_POWER_OFF: 'POWERED_OFF', STORAGE_FENCE: 'CLIENTS_BLOCKLISTED', NODE_REBOOT: 'NODE_REBOOTED' };

  /** An operator's receipt for the pilot's predecessor, on `method`'s terms, with `change` made to it. */
  function receipt(p: Pilot, method: Method, change: Change = () => undefined) {
    const { mapping: m, w, start } = p;
    const at = (seconds: number) => new Date(w.clock.ms - seconds * 1000).toISOString();
    const r: any = {
      schemaVersion: 1,
      kind: FENCING_RECEIPT_KIND,
      method,
      predecessor: {
        runnerId: m.runnerId, generation: m.generation, podName: m.podName, podUid: m.podUid, nodeName: m.nodeName, nodeUid: start.node.uid,
        pvcUid: m.pvcUid, volumeHandle: m.volumeHandle, rbdImage: { pool: start.image.pool, image: start.image.name },
      },
      action: { performedBy: 'operator@example.invalid', performedAt: at(180), description: 'fenced', reference: 'CHG-1' },
      verification: {
        observedBy: 'on-call@example.invalid', observedAt: at(60), evidenceReference: 'REC-1',
        result: RESULT[method],
      },
    };
    if (method === 'NODE_POWER_OFF') r.nodePowerOff = { mechanism: 'BMC', quarantined: true, quarantineReference: 'node-a tainted out-of-service' };
    if (method === 'NODE_REBOOT') {
      r.nodeReboot = { rebootedAt: at(180), bootedAt: at(120), bootId: randomUUID(), storageWatchersVerifiedNoneAt: at(90), evidenceReference: 'rbd status: no watchers' };
    }
    if (method === 'STORAGE_FENCE') {
      r.storageFence = {
        procedureReference: 'client-fence-v1',
        blocklistedClients: [{ address: '192.0.2.10:0/5', nonce: '5' }, { ...start.daemon.watcher }],
        osdMapEpoch: 7, propagationVerifiedAt: at(90), persistent: true, expiresAt: null, rejoinPolicy: 'after a reinstall',
      };
    }
    change(r);
    return r;
  }

  const WRONG_RECEIPTS: Array<[method: 'NODE_POWER_OFF' | 'STORAGE_FENCE', label: string, change: Change, cause: RegExp]> = [
    ['NODE_POWER_OFF', "another node of that name", (r) => void (r.predecessor.nodeUid = 'node-a-before-its-reinstall'), /predecessor\.nodeUid is .*, not the daemon record's "node-a-uid"/],
    ['NODE_POWER_OFF', 'another node', (r) => void (r.predecessor.nodeName = 'node-b'), /predecessor\.nodeName is "node-b"/],
    ['NODE_POWER_OFF', 'another image', (r) => void (r.predecessor.rbdImage.image = 'csi-vol-other'), /predecessor\.rbdImage\.image is "csi-vol-other"/],
    ['NODE_POWER_OFF', 'a node not kept out', (r) => void (r.nodePowerOff.quarantined = false), /quarantined must be true/],
    ['STORAGE_FENCE', 'other clients only', (r) => void r.storageFence.blocklistedClients.pop(), /blocklistedClients does not list the storage daemon's client/],
    ['STORAGE_FENCE', "the daemon's address with another nonce", (r) => void (r.storageFence.blocklistedClients[1].nonce = '6'), /does not list the storage daemon's client/],
    ['STORAGE_FENCE', "the daemon's nonce at another address", (r) => void (r.storageFence.blocklistedClients[1].address = '192.0.2.11:0/6'), /does not list the storage daemon's client/],
    ['STORAGE_FENCE', 'a blocklist that expires', (r) => void (r.storageFence.expiresAt = '2099-01-01T00:00:00Z'), /expiresAt must be null/],
    ['STORAGE_FENCE', 'a temporary blocklist', (r) => void (r.storageFence.persistent = false), /persistent must be true/],
    ['STORAGE_FENCE', 'another node of that name', (r) => void (r.predecessor.nodeUid = 'other'), /predecessor\.nodeUid is "other"/],
  ];
  const ONLY_POWER_OFF = /method STORAGE_FENCE cannot be checked: blk-\S+-1 names no client .*only NODE_POWER_OFF covers it/;
  const NO_REBOOT = /method NODE_REBOOT does not apply to a direct-attached volume/;
  const notStopped: Change = HELD.find(([label]) => label === 'NOT_STOPPED')![1];

  await run('(1a) a restart waits on every record but the STOPPED one of its own daemon', async () => {
    const p = await pilot();
    await p.crash();
    await everyRecord(p, 'WAITING');
    const status = await p.w.service.status(p.ownerId);
    assert.equal(status.reason?.code, WAIT);
    assert.equal('detail' in status.reason!, false, 'the owner is not shown the infrastructure');
    const now = await p.replaced();
    const proof = now.fencingReceipt as { kind: string; directAttached?: boolean; storageReceipt?: unknown };
    assert.deepEqual([proof.kind, proof.directAttached, proof.storageReceipt], ['OBSERVED_STOP', true, undefined]);
    assert.equal(p.w.cluster.count('listVolumeAttachments') > 0, true, 'a create still looks for an attachment of the volume');
    p.readOnly();
  });

  await run('(1b) so does going to sleep: neither the generation nor its compute is let go before', async () => {
    const p = await pilot();
    const { w, ownerId, mapping } = p;
    w.advance(w.profile.lifecycle.idleSeconds * 1000 + 1_000);
    await w.heartbeat(mapping.runnerId, { idleSeconds: w.profile.lifecycle.idleSeconds + 1 });
    assert.equal(await w.primary.reconcile(mapping.id), 'DRAINING');
    const draining = await w.mappingOf(ownerId);
    await managedRunnerHeartbeat(w.prisma, { mappingId: mapping.id, generation: mapping.generation, podUid: mapping.podUid! },
      { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() }, w.now());
    w.cluster.stopPod(p.podName);
    await w.primary.reconcile(mapping.id);
    await everyRecord(p, 'DRAINING');
    assert.equal((await w.ledger()).pool.pods, 1, 'its compute is held while it waits');
    assert.equal(await w.primary.reconcile(mapping.id), 'SLEEPING');
    const asleep = await w.mappingOf(ownerId);
    assert.deepEqual([asleep.generation, asleep.podUid, asleep.lastError], [mapping.generation + 1, null, null]);
    assert.equal((await w.ledger()).pool.pods, 0);
    p.readOnly();
  });

  await run('(1c) a failed start sealed before RBD open releases the gate without a receipt', async () => {
    const p = await pilot();
    await p.crash();
    const beforeOpen = (change: Change = () => undefined) => p.stoppedRecord((r) => {
      r.start.daemon.rbdOpen = false;
      r.stop.daemon.rbdOpen = false;
      delete r.start.daemon.watcher;
      delete r.stop.daemon.watcher;
      r.stop.proof = 'BEFORE_RBD_OPEN';
      r.stop.checks = stagedChecks(r);
      change(r);
    });
    for (const [label, change, cause] of [
      ['no proof', (r) => void delete r.stop.proof, /stop\.proof must be BEFORE_RBD_OPEN or NODE_AND_CEPH/],
      ['no observations', (r) => void (r.stop.checks = []), /stop\.checks do not match the daemon and proof observations/],
      ['the wrong proof', (r) => void (r.stop.proof = 'NODE_AND_CEPH'), /NODE_AND_CEPH requires rbdOpen:true/],
      ['another open state judged', (r) => void (r.stop.daemon.rbdOpen = true), /stop\.daemon\.rbdOpen is true, not the start part's false/],
      ['another PID judged', (r) => void (r.stop.daemon.pid += 1), /stop\.daemon\.pid is [0-9]+, not the start part's [0-9]+/],
      ['a watcher before open', (r) => void (r.start.daemon.watcher = { address: '192.0.2.10:0/5', nonce: '5' }), /watcher is present although rbdOpen is false/],
    ] as Array<[string, Change, RegExp]>) {
      p.writeRecord(beforeOpen(change));
      await p.held('WAITING', WAIT, cause, label);
    }
    p.writeRecord(beforeOpen());
    assert.equal(p.w.cluster.object('configmaps', managedFencingReceiptName(p.mapping.runnerId)), undefined, 'no operator receipt');
    const now = await p.replaced();
    const proof = now.fencingReceipt as { kind: string; directAttached?: boolean; storageReceipt?: unknown };
    assert.deepEqual([proof.kind, proof.directAttached, proof.storageReceipt], ['OBSERVED_STOP', true, undefined]);
    p.readOnly();
  });

  await run('(1d) an uncertain open still needs the node and Ceph proof', async () => {
    const p = await pilot();
    await p.crash();
    const openRequested = (change: Change = () => undefined) => p.stoppedRecord((r) => {
      r.start.daemon.rbdOpen = true;
      r.stop.daemon.rbdOpen = true;
      delete r.start.daemon.watcher;
      delete r.stop.daemon.watcher;
      r.stop.proof = 'NODE_AND_CEPH';
      r.stop.checks = stagedChecks(r);
      change(r);
    });
    p.writeRecord(openRequested((r) => void delete r.stop.proof));
    await p.held('WAITING', WAIT, /stop\.proof must be BEFORE_RBD_OPEN or NODE_AND_CEPH/, 'missing ordinary proof');
    p.writeRecord(openRequested((r) => void (r.stop.proof = 'BEFORE_RBD_OPEN')));
    await p.held('WAITING', WAIT, /BEFORE_RBD_OPEN requires rbdOpen:false and no watcher/, 'uncertain open called pre-open');
    p.writeRecord(openRequested());
    assert.equal(p.w.cluster.object('configmaps', managedFencingReceiptName(p.mapping.runnerId)), undefined, 'no operator receipt');
    await p.replaced();
    p.readOnly();

    const upgraded = await pilot();
    await upgraded.crash();
    const legacy = upgraded.stoppedRecord();
    assert.equal(legacy.start.daemon.rbdOpen, undefined, 'the original record has no open-state field');
    legacy.stop.proof = 'NODE_AND_CEPH';
    legacy.stop.checks = stagedChecks(legacy);
    upgraded.writeRecord(legacy);
    await upgraded.replaced();
    upgraded.readOnly();
  });

  await run('(2) a Pod gone unobserved needs a receipt that covers the daemon its record names', async () => {
    for (const method of ['NODE_POWER_OFF', 'STORAGE_FENCE'] as const) {
      const p = await pilot();
      p.w.cluster.remove('pods', p.podName);
      // The record is no report of the Pod: even STOPPED, the mapping fences and waits for an operator.
      p.writeRecord(p.stoppedRecord());
      assert.equal(await p.w.primary.reconcile(p.mapping.id), 'FENCING');
      await p.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', /gone without a stop proof/, `${method}: the record alone`);

      // The unreachable node's plugin never judged its daemon.
      const live = p.stoppedRecord((r) => void (r.stop = null));
      p.writeRecord(live);
      for (const [of, label, change, cause] of WRONG_RECEIPTS.filter(([of]) => of === method)) {
        p.leaveReceipt(receipt(p, of, change));
        await p.held('FENCING', 'FENCING_RECEIPT_INVALID', cause, `${of}: ${label}`);
      }
      p.leaveReceipt(receipt(p, method));
      if (method === 'STORAGE_FENCE') {
        // Its clients cannot be checked with no start part to say which one the daemon was.
        p.removeRecord();
        await p.held('FENCING', 'FENCING_RECEIPT_INVALID', ONLY_POWER_OFF, 'no record');
        p.writeRecord(p.stoppedRecord((r) => { r.start.pod.uid = randomUUID(); r.stop = null; }));
        await p.held('FENCING', 'FENCING_RECEIPT_INVALID', ONLY_POWER_OFF, "another Pod's record");
        p.writeRecord(p.stoppedRecord((r) => { delete r.start.daemon; r.stop = null; }));
        await p.held('FENCING', 'FENCING_RECEIPT_INVALID', /names no client a storage fence could cover/, 'a daemon whose client was never recorded');
      }

      p.writeRecord(live);
      p.leaveReceipt(receipt(p, method));
      const now = await p.replaced();
      const proof = now.fencingReceipt as { kind: string; receipt: { method: string }; daemon: { node: unknown; daemon: { watcher: unknown } } };
      assert.deepEqual([proof.kind, proof.receipt.method, proof.daemon.node, proof.daemon.daemon.watcher],
        ['FENCING_RECEIPT', method, live.start.node, live.start.daemon.watcher], 'the daemon it covered is recorded with it');
      p.readOnly();
    }
  });

  await run('(2b) a power-off covers a daemon whose identity its node never got to record', async () => {
    const p = await pilot();
    p.w.cluster.remove('pods', p.podName);
    p.writeRecord(p.stoppedRecord((r) => { delete r.start.daemon; r.stop = null; }));
    assert.equal(await p.w.primary.reconcile(p.mapping.id), 'FENCING');
    p.leaveReceipt(receipt(p, 'NODE_POWER_OFF'));
    await p.replaced();
  });

  await run('(3) after an observed stop, the same receipts stand in for a record that stays NOT_STOPPED', async () => {
    for (const method of ['NODE_POWER_OFF', 'STORAGE_FENCE'] as const) {
      const p = await pilot();
      await p.crash();
      p.writeRecord(p.stoppedRecord(notStopped));
      await p.held('WAITING', WAIT, /NOT_STOPPED: unit/, method);
      for (const [of, label, change, cause] of WRONG_RECEIPTS.filter(([of]) => of === method)) {
        p.leaveReceipt(receipt(p, of, change));
        const waiting = await p.held('WAITING', WAIT, cause, `${of}: ${label}`);
        assert.match((waiting.lastError as { detail: string }).detail, /^daemon record \S+: NOT_STOPPED: unit/, 'the holder is still named first');
      }
      p.leaveReceipt(receipt(p, method));
      const proof = (await p.replaced()).fencingReceipt as { kind: string; storageReceipt: { receipt: { method: string } } };
      assert.deepEqual([proof.kind, proof.storageReceipt.receipt.method], ['OBSERVED_STOP', method], 'both proofs are kept');
      p.readOnly();
    }
  });

  await run('(4) what counts is the shape of the generation being retired, not the one selected next', async () => {
    // A live VM generation, its runner already selected back to runc and the VM shape since turned off in the profile.
    const vm = await pilot();
    await vm.select(false);
    vm.w.profile.runner.vm = { enabled: false };
    vm.writeRecord(vm.stoppedRecord(notStopped));
    await vm.crash();
    await vm.held('WAITING', WAIT, /NOT_STOPPED/, 'rolled back to runc while its daemon runs');
    vm.writeRecord(vm.stoppedRecord());
    await vm.replaced();
    assert.equal(isManagedVmPod(vm.w.cluster.object<Pod>('pods', vm.podName)!), false);

    // The same with nothing observed of its Pod.
    const lost = await pilot();
    await lost.select(false);
    lost.w.cluster.remove('pods', lost.podName);
    assert.equal(await lost.w.primary.reconcile(lost.mapping.id), 'FENCING');
    lost.writeRecord(lost.stoppedRecord((r) => void (r.stop = null)));
    lost.leaveReceipt(receipt(lost, 'STORAGE_FENCE', (r) => void r.storageFence.blocklistedClients.pop()));
    await lost.held('FENCING', 'FENCING_RECEIPT_INVALID', /does not list the storage daemon's client/, 'fenced after the selection changed');

    // A live runc generation selected for the VM shape: its attachment holds the volume, and no record is looked for.
    const runc = await pilot(false);
    await runc.select(true);
    runc.w.cluster.autoDetach = false;
    await runc.crash();
    await runc.held('WAITING', 'VOLUME_STILL_ATTACHED', /^csi-pvc-/, 'runc still attached');
    assert.equal(runc.w.cluster.count('get', 'daemonrecords'), 0, 'no record is read for a volume its host attaches');
    runc.w.cluster.volumeAttachments.clear();
    await runc.replaced();
    assert.equal(isManagedVmPod(runc.w.cluster.object<Pod>('pods', runc.podName)!), true);
  });

  await run('(5) a switch to a restored volume retires a stopped VM generation only once its daemon is', async () => {
    const p = await pilot();
    const { w, ownerId, mapping } = p;
    const recorded = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', mapping.pvcName)!;
    p.writeRecord(p.stoppedRecord(notStopped));
    w.cluster.stopPod(p.podName, 1);
    assert.equal(await w.primary.reconcile(mapping.id), 'BACKOFF');
    w.cluster.remove('persistentvolumeclaims', mapping.pvcName);
    w.clock.ms = (await w.mappingOf(ownerId)).nextAttemptAt!.getTime() + 1;
    assert.equal(await w.primary.reconcile(mapping.id), 'FAILED');
    const failed: ManagedRunner = await w.mappingOf(ownerId);
    assert.equal((failed.lastError as { code: string }).code, 'PVC_MISSING');
    // The operator's restored claim, as the runbook makes it: the recorded one's marks, its own UID and PV.
    const { name, namespace, labels, annotations } = recorded.metadata;
    const { volumeName: _bound, ...spec } = recorded.spec;
    const restored = w.cluster.plant<PersistentVolumeClaim>('persistentvolumeclaims', { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name, namespace, labels, annotations }, spec });
    const request = () => w.primary.switchVolume({
      mappingId: mapping.id, actorId: ownerId, revision: failed.revision, volumeUid: restored.metadata.uid!, confirmReplacement: false, reason: 'restored', idempotencyKey: randomUUID(),
    });
    await assert.rejects(request(), (e: any) => e.check === 'RECORDED_VOLUME_IN_USE' && /NOT_STOPPED/.test(e.detail ?? e.message));
    assert.equal((await w.mappingOf(ownerId)).generation, mapping.generation);
    p.writeRecord(p.stoppedRecord());
    const { mapping: switched } = await request();
    assert.deepEqual([switched.generation, switched.pvcUid], [mapping.generation + 1, restored.metadata.uid]);
    p.readOnly();
  });

  await run('(5b) with no stop observed, the switch takes only a receipt that covers the daemon', async () => {
    for (const recorded of [true, false]) {
      const p = await pilot();
      const { w, ownerId, mapping } = p;
      const label = recorded ? 'a recorded daemon' : 'no record';
      if (recorded) p.writeRecord(p.stoppedRecord((r) => void (r.stop = null)));
      else p.removeRecord();
      const claim = w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', mapping.pvcName)!;
      w.cluster.remove('persistentvolumeclaims', mapping.pvcName);
      assert.equal(await w.primary.reconcile(mapping.id), 'FAILED', label);
      w.cluster.remove('pods', p.podName);
      const failed = await w.mappingOf(ownerId);
      assert.deepEqual([(failed.lastError as { code: string }).code, failed.podUid, failed.fencingReceipt], ['PVC_MISSING', mapping.podUid, null], label);
      const { name, namespace, labels, annotations } = claim.metadata;
      const { volumeName: _bound, ...spec } = claim.spec;
      const restored = w.cluster.plant<PersistentVolumeClaim>('persistentvolumeclaims', { apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: { name, namespace, labels, annotations }, spec });
      const request = () => w.primary.switchVolume({
        mappingId: mapping.id, actorId: ownerId, revision: failed.revision, volumeUid: restored.metadata.uid!, confirmReplacement: false, reason: 'restored', idempotencyKey: randomUUID(),
      });
      const refused = async (cause: RegExp, why: string) => {
        await assert.rejects(request(), (e: any) => e.check === 'RECORDED_VOLUME_IN_USE' && cause.test(e.detail), `${label}: ${why}`);
        const now = await w.mappingOf(ownerId);
        assert.deepEqual([now.generation, now.podUid, now.pvcUid, now.revision, now.fencingReceipt], [mapping.generation, mapping.podUid, mapping.pvcUid, failed.revision, null], `${label}: ${why}: nothing written`);
      };
      await refused(/^nothing proves Pod .* stopped$/, 'no receipt');
      const wrong: Array<[Method, Change, RegExp]> = [
        ['NODE_REBOOT', () => undefined, NO_REBOOT],
        ['NODE_POWER_OFF', (r) => void (r.predecessor.nodeName = 'node-b'), /predecessor\.nodeName is "node-b"/],
        recorded
          ? ['NODE_POWER_OFF', (r) => void (r.predecessor.nodeUid = 'node-a-before-its-reinstall'), /predecessor\.nodeUid is .*, not the daemon record's/]
          : ['STORAGE_FENCE', () => undefined, ONLY_POWER_OFF],
        ...(recorded ? [['STORAGE_FENCE', (r: any) => void r.storageFence.blocklistedClients.pop(), /does not list the storage daemon's client/] as [Method, Change, RegExp]] : []),
      ];
      for (const [method, change, cause] of wrong) {
        p.leaveReceipt(receipt(p, method, change));
        await refused(cause, method);
      }
      p.leaveReceipt(receipt(p, 'NODE_POWER_OFF'));
      const { mapping: switched } = await request();
      assert.deepEqual([switched.managementState, switched.generation, switched.podUid, switched.pvcUid], ['SLEEPING', mapping.generation + 1, null, restored.metadata.uid], label);
      const proof = switched.fencingReceipt as { kind: string; receipt: { method: string }; daemon?: { node: unknown }; unrecordedDaemon?: { node: { name: string } } };
      assert.deepEqual([proof.kind, proof.receipt.method, (proof.daemon ?? proof.unrecordedDaemon)!.node],
        ['FENCING_RECEIPT', 'NODE_POWER_OFF', recorded ? p.start.node : { name: 'node-a', uid: null }], `${label}: the daemon it covered is recorded with it`);
      p.readOnly();
    }
  });

  /** Every way a generation is left with no usable record of its daemon, the Pod's node still not in doubt. */
  const UNRECORDED: Array<[label: string, leave: (p: Pilot) => void, cause: RegExp]> = [
    ['missing', (p) => p.removeRecord(), /daemon record blk-\S+-1: missing;/],
    ['not JSON', (p) => p.plantRaw({ 'daemon.json': '{"version":1,' }), /daemon\.json is missing or not JSON;/],
    ['no start part', (p) => p.writeRecord(p.stoppedRecord((r) => void delete r.start)), /start\.runner is undefined/],
    ["another Pod's", (p) => p.writeRecord(p.stoppedRecord((r) => void (r.start.pod.uid = randomUUID()))), /start\.pod\.uid is /],
  ];
  const RELEASED_BY = /; released by a receipt in ConfigMap mr-fence-\S+: NODE_POWER_OFF of node node-a (\(UID node-a-uid\) )?for generation 1$/;
  /** Receipts that prove nothing about that generation's daemon. */
  const NOT_ITS_RECEIPT: Array<[label: string, method: 'NODE_POWER_OFF' | 'STORAGE_FENCE', change: Change, cause: RegExp]> = [
    ['another node', 'NODE_POWER_OFF', (r) => void (r.predecessor.nodeName = 'node-b'), /predecessor\.nodeName is "node-b", not the recorded "node-a"/],
    ['another runner', 'NODE_POWER_OFF', (r) => void (r.predecessor.runnerId = randomUUID()), /predecessor\.runnerId is /],
    ['another generation', 'NODE_POWER_OFF', (r) => void (r.predecessor.generation = 2), /predecessor\.generation is 2, not the recorded 1/],
    ['another Pod', 'NODE_POWER_OFF', (r) => void (r.predecessor.podUid = randomUUID()), /predecessor\.podUid is /],
    ['a node not kept out', 'NODE_POWER_OFF', (r) => void (r.nodePowerOff.quarantined = false), /quarantined must be true/],
    ['a power-off nobody observed', 'NODE_POWER_OFF', (r) => void delete r.verification, /verification\.observedAt must be/],
    ['a storage fence', 'STORAGE_FENCE', () => undefined, ONLY_POWER_OFF],
  ];

  await run('(6a) with no usable record, a gone Pod waits for the power-off of its own node', async () => {
    for (const [label, leave, cause] of UNRECORDED) {
      const p = await pilot();
      p.w.cluster.remove('pods', p.podName);
      leave(p);
      assert.equal(await p.w.primary.reconcile(p.mapping.id), 'FENCING');
      await p.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', cause, label);
      await p.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', RELEASED_BY, label);
      for (const [of, method, change, why] of NOT_ITS_RECEIPT) {
        p.leaveReceipt(receipt(p, method, change));
        await p.held('FENCING', 'FENCING_RECEIPT_INVALID', why, `${label}: ${of}`);
      }
      p.leaveReceipt(receipt(p, 'NODE_POWER_OFF'));
      const proof = (await p.replaced()).fencingReceipt as { kind: string; daemon?: unknown; unrecordedDaemon: { node: { name: string } } };
      assert.deepEqual([proof.kind, proof.daemon, proof.unrecordedDaemon.node.name], ['FENCING_RECEIPT', undefined, 'node-a'], label);
      p.readOnly();
    }
  });

  await run('(6b) so does one whose stop was observed', async () => {
    for (const [label, leave, cause] of UNRECORDED) {
      const p = await pilot();
      await p.crash();
      leave(p);
      await p.held('WAITING', WAIT, cause, label);
      await p.held('WAITING', WAIT, RELEASED_BY, label);
      for (const [of, method, change, why] of NOT_ITS_RECEIPT) {
        p.leaveReceipt(receipt(p, method, change));
        await p.held('WAITING', WAIT, why, `${label}: ${of}`);
      }
      p.leaveReceipt(receipt(p, 'NODE_POWER_OFF'));
      const proof = (await p.replaced()).fencingReceipt as { kind: string; storageReceipt: { unrecordedDaemon: { node: { name: string } } } };
      assert.deepEqual([proof.kind, proof.storageReceipt.unrecordedDaemon.node.name], ['OBSERVED_STOP', 'node-a'], label);
      p.readOnly();
    }
  });

  await run('(6c) a VM Pod that ended before its volume was published: its node is recorded while the Pod is there', async () => {
    const p = await pilot();
    const { w, mapping } = p;
    p.removeRecord();
    // The mapping never got to record where the Pod was placed, and no container of it ever started.
    await db.managedRunner.update({ where: { id: mapping.id }, data: { nodeName: null, managementState: 'FENCING' } });
    const pod = w.cluster.object<Pod>('pods', p.podName)!;
    pod.status = { phase: 'Failed', containerStatuses: (pod.spec.containers as Array<{ name: string }>).map(({ name }) => ({ name, state: { waiting: { reason: 'ContainerCreating' } } })) };
    assert.equal(await w.primary.reconcile(mapping.id), 'FENCING');
    assert.equal((await w.mappingOf(p.ownerId)).nodeName, 'node-a');
    w.cluster.remove('pods', p.podName);
    await p.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', RELEASED_BY, 'never published');
    p.leaveReceipt(receipt(p, 'NODE_POWER_OFF'));
    await p.replaced();
  });

  await run('(6d) where the node is in doubt, no receipt releases it', async () => {
    // The record names another node than the one the mapping recorded: powering off either leaves the other.
    const torn = await pilot();
    torn.w.cluster.remove('pods', torn.podName);
    torn.writeRecord(torn.stoppedRecord((r) => { r.start.node = { name: 'node-b', uid: 'node-b-uid' }; r.stop = null; }));
    assert.equal(await torn.w.primary.reconcile(torn.mapping.id), 'FENCING');
    await torn.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', /no receipt releases it: the record names node node-b, the mapping node-a$/, 'two nodes');
    for (const node of [{ nodeName: 'node-a', nodeUid: 'node-a-uid' }, { nodeName: 'node-b', nodeUid: 'node-b-uid' }]) {
      torn.leaveReceipt(receipt(torn, 'NODE_POWER_OFF', (r) => void Object.assign(r.predecessor, node)));
      await torn.held('FENCING', 'FENCING_RECEIPT_INVALID', /no storage daemon is known for it to cover: .*no receipt releases it/, node.nodeName);
    }

    // The same node name with another UID than the unusable record still gives.
    const renamed = await pilot();
    renamed.w.cluster.remove('pods', renamed.podName);
    renamed.writeRecord(renamed.stoppedRecord((r) => { delete r.start.pvcUid; r.stop = null; }));
    assert.equal(await renamed.w.primary.reconcile(renamed.mapping.id), 'FENCING');
    renamed.leaveReceipt(receipt(renamed, 'NODE_POWER_OFF', (r) => void (r.predecessor.nodeUid = 'node-a-reinstalled')));
    await renamed.held('FENCING', 'FENCING_RECEIPT_INVALID', /predecessor\.nodeUid is "node-a-reinstalled", not the daemon record's "node-a-uid"/, 'reinstalled');

    // No record, and the Pod vanished before the manager saw where it was placed.
    const unplaced = await pilot();
    unplaced.removeRecord();
    unplaced.w.cluster.remove('pods', unplaced.podName);
    await db.managedRunner.update({ where: { id: unplaced.mapping.id }, data: { nodeName: null } });
    assert.equal(await unplaced.w.primary.reconcile(unplaced.mapping.id), 'FENCING');
    await unplaced.held('FENCING', 'PREDECESSOR_STOP_UNPROVEN', /missing; no receipt releases it: the mapping recorded no node$/, 'no node');
    unplaced.leaveReceipt(receipt(unplaced, 'NODE_POWER_OFF', (r) => void (r.predecessor.nodeName = 'node-a')));
    await unplaced.held('FENCING', 'FENCING_RECEIPT_INVALID', /no storage daemon is known for it to cover/, 'no node, a receipt for some node');
  });

  await run('(8) a node reboot releases a runc generation and never a VM one', async () => {
    for (const recorded of [true, false]) {
      const label = recorded ? 'a recorded daemon' : 'no record';
      const leave = (p: Pilot) => (recorded ? p.writeRecord(p.stoppedRecord(notStopped)) : p.removeRecord());
      const gone = await pilot();
      gone.w.cluster.remove('pods', gone.podName);
      leave(gone);
      assert.equal(await gone.w.primary.reconcile(gone.mapping.id), 'FENCING');
      gone.leaveReceipt(receipt(gone, 'NODE_REBOOT'));
      await gone.held('FENCING', 'FENCING_RECEIPT_INVALID', NO_REBOOT, `${label}, Pod gone unobserved`);

      const stopped = await pilot();
      await stopped.crash();
      leave(stopped);
      stopped.leaveReceipt(receipt(stopped, 'NODE_REBOOT'));
      await stopped.held('WAITING', WAIT, NO_REBOOT, `${label}, stop observed`);
    }

    const runc = await pilot(false);
    runc.w.cluster.remove('pods', runc.podName);
    assert.equal(await runc.w.primary.reconcile(runc.mapping.id), 'FENCING');
    runc.w.cluster.volumeAttachments.clear();
    runc.leaveReceipt(receipt(runc, 'NODE_REBOOT'));
    const proof = (await runc.replaced()).fencingReceipt as { kind: string; receipt: { method: string }; daemon?: unknown; unrecordedDaemon?: unknown };
    assert.deepEqual([proof.kind, proof.receipt.method, proof.daemon, proof.unrecordedDaemon], ['FENCING_RECEIPT', 'NODE_REBOOT', undefined, undefined]);
    assert.equal(runc.w.cluster.count('get', 'daemonrecords'), 0, 'no record is read for a volume its host attaches');
  });

  /** What the kubelet says of a mount the storage plugin refused, and the plugin's answer once the record is sealed. */
  const mountEvent = (code: string, said: string) => `MountVolume.SetUp failed for volume "blk" : rpc error: code = ${code} desc = ${said}`;
  const UNREACHABLE = 'QMP blockdev-add: read unix @->/run/orbit-blk-qmp/x/qmp.sock: i/o timeout';
  const WRONG_KEY = 'cannot read Ceph watchers: rbd: exit status 13';

  /** A VM-shaped runner whose first Pod is on its node with nothing mounted; the test plays the plugin and the kubelet. */
  async function mounting(log?: { warn: (m: string) => void; error: (m: string) => void }) {
    const w = managedRunnerWorld(db, { files: true, log });
    w.profile.runner.vm = { ...TEST_VM_CONFIG };
    w.profile.capacity.compute!.kvmSlots = 4;
    await w.runtime.worker.stop();
    const adminId = await w.makeUser('admin');
    const ownerId = await w.makeUser('pilot');
    await w.service.ensure(ownerId, `ensure-${ownerId}`);
    await new ManagedRunnerSizeAdminController(w.prisma, w.runtime, new ManagedRunnerService(w.prisma, { enabled: true, problem: null }, w.runtime)).setVmShape({ ownerId: adminId, actorId: adminId, email: 'admin@example.invalid' }, ownerId, { enabled: true });
    w.cluster.blkPlugin = false;
    w.cluster.podPhase = 'Pending';
    w.cluster.kubeletReportsDeletions = false;
    const now = () => w.mappingOf(ownerId);
    const id = (await now()).id;
    const podName = managedPodName((await now()).runnerId);
    const pass = () => w.primary.reconcile(id);
    const pod = () => w.cluster.object<Pod>('pods', podName);
    const said = async () => (await now()).lastError as { code: string; message: string; detail?: string; restart?: { code: string } } | null;
    const event = (message: string) => w.cluster.addEvent(podName, { type: 'Warning', reason: 'FailedMount', message, at: w.now(), host: 'node-a' });
    /** The record of the Pod's generation, as a failed open leaves it (bgj_0d6e0c7b4b34): the intent, no watcher, sealed. */
    const seal = (change: Change = () => undefined) => {
      const made = w.cluster.daemonRecord(pod()!);
      const r = JSON.parse(made.data!['daemon.json']);
      r.start.daemon.rbdOpen = true;
      delete r.start.daemon.watcher;
      r.stop = { verdict: 'STOPPED', judgedAt: w.now().toISOString(), daemon: structuredClone(r.start.daemon), proof: 'NODE_AND_CEPH' };
      r.stop.checks = stagedChecks(r);
      change(r);
      w.cluster.remove('daemonrecords', made.metadata.name);
      return w.cluster.plant<ConfigMap>('daemonrecords', { ...made, data: { 'daemon.json': JSON.stringify(r) } });
    };
    /** What a kubelet (k3s v1.37.2) reports of a deleted Pod it never made a sandbox for. */
    const neverRan = () => w.cluster.mutate<Pod>('pods', podName, (p) => {
      p.status = {
        phase: 'Failed',
        conditions: [{ type: 'PodReadyToStartContainers', status: 'False' }],
        initContainerStatuses: [{ name: 'net', state: { terminated: { exitCode: 137, reason: 'ContainerStatusUnknown' } } }],
        containerStatuses: [{ name: 'vmm', state: { waiting: { reason: 'PodInitializing' } } }],
      };
    });
    const pastBackoff = async () => void (w.clock.ms = (await now()).nextAttemptAt!.getTime() + 1);
    /** Passes until the generation's Pod is recorded with the node it is on. */
    const placed = async (generation: number) => {
      for (let i = 0; i < 6 && !((await now()).podUid && (await now()).generation === generation); i += 1) await pass();
      const m = await now();
      assert.deepEqual([m.generation, m.managementState, m.podUid, m.nodeName], [generation, 'STARTING', pod()!.metadata.uid, 'node-a']);
      return m;
    };
    /** The kubelet mounts the volume, and the VM comes up and reports in. */
    const comesUp = async () => {
      w.cluster.mutate<Pod>('pods', podName, (p) => void (p.status = { phase: 'Running', conditions: [{ type: 'PodReadyToStartContainers', status: 'True' }] }));
      w.advance(1_000);
      await w.heartbeat((await now()).runnerId);
    };
    const deletes = () => w.cluster.calls.filter((c) => c.op === 'delete' && c.kind === 'pods');
    await placed(1);
    return { w, ownerId, now, pass, pod, podName, said, event, seal, neverRan, pastBackoff, placed, comesUp, deletes };
  }

  await run('(7a) a sealed failed start is retired by itself, and the next generation starts', async () => {
    const m = await mounting();
    m.event(mountEvent('Unavailable', UNREACHABLE));
    // The failed publish is still being taken back: the reason shows, and the Pod is left alone.
    m.seal((r) => void (r.stop = null));
    assert.equal(await m.pass(), 'WAITING');
    assert.equal((await m.said())!.code, 'VOLUME_NOT_MOUNTED');
    assert.match((await m.said())!.detail!, /^QMP blockdev-add: read unix .*: i\/o timeout$/);
    assert.equal(m.deletes().length, 0);

    const first = await m.now();
    const record = m.seal();
    m.w.advance(60_000);
    m.event(mountEvent('FailedPrecondition', "generation 1's record is sealed; a new generation is needed"));
    assert.equal(await m.pass(), 'WAITING');
    assert.deepEqual(m.deletes().map((c) => [c.name, c.gracePeriodSeconds! > 0]), [[m.podName, true]], 'the Pod is asked to stop, with its grace');
    assert.equal((await m.now()).generation, 1, 'asking is no proof');
    assert.equal(await m.pass(), 'WAITING', 'its kubelet has not reported it stopped');
    assert.equal(m.deletes().length, 1);
    m.neverRan();
    assert.equal(await m.pass(), 'BACKOFF');
    const waiting = await m.now();
    assert.deepEqual([waiting.managementState, waiting.attempt, waiting.generation], ['REQUESTED', 1, 1]);
    assert.ok(waiting.nextAttemptAt! > m.w.now(), 'the ordinary backoff');
    const said = (await m.said())!;
    assert.equal(said.code, 'POD_RESTARTING_VOLUME_FAILED');
    assert.match(said.message, /could not be opened.*Cause: QMP blockdev-add: .*i\/o timeout$/, 'why the start failed, not that its record is sealed');
    assert.equal((await m.w.service.status(m.ownerId)).reason?.message, said.message, 'its owner reads it');

    await m.pastBackoff();
    const second = await m.placed(2);
    assert.notEqual(second.podUid, first.podUid);
    assert.equal(second.pvcUid, first.pvcUid);
    const proof = second.fencingReceipt as { kind: string; directAttached?: boolean; storageReceipt?: unknown; predecessor: { podUid: string } };
    assert.deepEqual([proof.kind, proof.directAttached, proof.storageReceipt, proof.predecessor.podUid], ['OBSERVED_STOP', true, undefined, first.podUid]);
    assert.deepEqual(m.w.cluster.object('daemonrecords', record.metadata.name), record, 'the sealed record is as the plugin left it');
    await m.comesUp();
    assert.equal(await m.pass(), 'READY');
    assert.equal(await m.said(), null);
    assert.deepEqual([...new Set(m.w.cluster.calls.filter((c) => c.kind === 'daemonrecords' || c.kind === 'configmaps').map((c) => c.op))], ['get']);
  });

  await run('(7b) a fault that stays ends FAILED with its reason, and is tried again on the slow retry', async () => {
    const m = await mounting();
    const { maxAttempts } = m.w.profile.lifecycle;
    for (let generation = 1; generation <= maxAttempts; generation += 1) {
      await m.placed(generation);
      m.event(mountEvent('Unavailable', UNREACHABLE));
      m.seal();
      assert.equal(await m.pass(), 'WAITING');
      m.neverRan();
      assert.equal(await m.pass(), generation < maxAttempts ? 'BACKOFF' : 'FAILED', `generation ${generation}`);
      assert.equal((await m.now()).attempt, generation);
      if (generation < maxAttempts) await m.pastBackoff();
    }
    const failed = await m.now();
    assert.equal(failed.managementState, 'FAILED');
    assert.equal((await m.said())!.code, 'POD_VOLUME_FAILED');
    const status = await m.w.service.status(m.ownerId);
    assert.match(status.reason!.message, /kept failing to open.*Cause: QMP blockdev-add: .*i\/o timeout$/);
    assert.equal(status.actions.canRetry, true);
    assert.ok(failed.nextAttemptAt! > m.w.now(), 'its slow retry is scheduled');
    // The fault is gone: the owner's retry goes through the same gate.
    await m.w.service.retry(m.ownerId, randomUUID(), failed.revision);
    await m.placed(maxAttempts + 1);
    await m.comesUp();
    assert.equal(await m.pass(), 'READY');
  });

  await run('(7c) a wrong key shows while the Pod waits, and past the deadline fails the runner under that reason', async () => {
    const m = await mounting();
    // No record and no daemon: the plugin's check before the start failed.
    m.event(mountEvent('Unavailable', WRONG_KEY));
    assert.equal(await m.pass(), 'WAITING');
    const said = (await m.said())!;
    assert.deepEqual([said.code, said.detail], ['VOLUME_NOT_MOUNTED', WRONG_KEY]);
    const status = await m.w.service.status(m.ownerId);
    assert.deepEqual([status.managementState, status.reason?.message.endsWith(`Cause: ${WRONG_KEY}`)], ['STARTING', true]);
    const { revision } = await m.now();
    m.w.advance(60_000);
    m.event(mountEvent('Unavailable', WRONG_KEY));
    assert.equal(await m.pass(), 'WAITING');
    assert.equal((await m.now()).revision, revision, 'the same reason is written once');

    // Fixed within the deadline: the reason goes, and the deadline runs from then.
    const fixed = await mounting();
    fixed.event(mountEvent('Unavailable', WRONG_KEY));
    await fixed.pass();
    const before = (await fixed.now()).startupDeadlineAt!;
    fixed.w.advance(60_000);
    fixed.w.cluster.mutate<Pod>('pods', fixed.podName, (p) => void (p.status!.conditions = [{ type: 'PodReadyToStartContainers', status: 'True' }]));
    assert.equal(await fixed.pass(), 'WAITING');
    assert.equal(await fixed.said(), null);
    assert.ok((await fixed.now()).startupDeadlineAt! > before);
    await fixed.comesUp();
    assert.equal(await fixed.pass(), 'READY');

    m.w.clock.ms = (await m.now()).startupDeadlineAt!.getTime() + 1;
    assert.equal(await m.pass(), 'FAILED');
    const failed = (await m.said())!;
    assert.deepEqual([failed.code, failed.detail, failed.message.endsWith(`Cause: ${WRONG_KEY}`)], ['STARTUP_TIMEOUT', WRONG_KEY, true]);
    assert.equal(m.deletes().length, 0, 'no record says its daemon stopped, so the Pod stays');
    // The key is fixed: the same Pod starts, and its runner is taken up again.
    await m.comesUp();
    let outcome = '';
    for (let i = 0; i < 4 && outcome !== 'READY'; i += 1) outcome = await m.pass();
    assert.equal(outcome, 'READY');
    assert.equal((await m.now()).generation, 1);
  });

  await run('(7d) only a sealed record of that very generation, and a volume not mounted, ends the wait', async () => {
    const m = await mounting();
    for (const [label, change] of [
      ['no judgement yet', (r) => void (r.stop = null)],
      ['NOT_STOPPED', (r) => void (r.stop = { verdict: 'NOT_STOPPED', judgedAt: r.stop.judgedAt, daemon: r.stop.daemon, holders: ['cannot read Ceph watchers'] })],
      ["another Pod's", (r) => void (r.start.pod.uid = randomUUID())],
      ['another generation', (r) => void (r.start.generation = 2)],
      ['another proof', (r) => void (r.stop.proof = 'BEFORE_RBD_OPEN')],
    ] as Array<[string, Change]>) {
      m.seal(change);
      assert.equal(await m.pass(), 'WAITING', label);
      assert.equal(m.deletes().length, 0, label);
    }
    // Mounted, its image being pulled: a slow pull is waited for as before, whatever the events still say.
    m.seal((r) => void (r.stop = null));
    m.event(mountEvent('Unavailable', UNREACHABLE));
    m.w.cluster.mutate<Pod>('pods', m.podName, (p) => void (p.status!.conditions = [{ type: 'PodReadyToStartContainers', status: 'True' }]));
    m.w.clock.ms = (await m.now()).startupDeadlineAt!.getTime() + 1;
    assert.equal(await m.pass(), 'WAITING');
    assert.equal(await m.said(), null);
    assert.ok((await m.now()).startupDeadlineAt! > m.w.now(), 'the deadline moved on');
  });

  await run('(7e) a manager that may not list events starts the next generation all the same', async () => {
    const warned: string[] = [];
    const m = await mounting({ warn: (line) => void warned.push(line), error: () => undefined });
    m.w.cluster.eventsRefused = true;
    for (let i = 0; i < 3; i += 1) assert.equal(await m.pass(), 'WAITING');
    assert.equal(await m.said(), null);
    assert.equal(warned.filter((line) => /cannot be read: .*events is forbidden/.test(line)).length, 1, 'said once');
    m.seal();
    assert.equal(await m.pass(), 'WAITING');
    m.neverRan();
    assert.equal(await m.pass(), 'BACKOFF');
    assert.match((await m.said())!.message, /Cause: its storage daemon did not start$/);
    await m.pastBackoff();
    await m.placed(2);
  });

  /** What the plugin's rollback writes while Ceph cannot be read: the stop not proven, the record NOT_STOPPED. */
  const CEPH_AWAY = 'cannot read Ceph watchers: rbd: exit status 110';
  const cephAway: Change = (r) => void (r.stop = { verdict: 'NOT_STOPPED', judgedAt: r.stop.judgedAt, daemon: r.stop.daemon, holders: [CEPH_AWAY] });
  const SEALED_ANSWER = mountEvent('FailedPrecondition', "generation 1's record is sealed; a new generation is needed");

  await run('(7f) a failed start left NOT_STOPPED while Ceph is away is retired once the plugin seals it', async () => {
    const m = await mounting();
    m.event(mountEvent('Unavailable', CEPH_AWAY));
    m.seal(cephAway);
    for (let i = 0; i < 3; i += 1) {
      assert.equal(await m.pass(), 'WAITING');
      m.w.advance(60_000);
      // The plugin judges it again on its sweep, and holds it with the same reason.
      m.seal((r) => { cephAway(r); r.stop.judgedAt = m.w.now().toISOString(); });
    }
    assert.equal(m.deletes().length, 0, 'NOT_STOPPED ends no wait');
    assert.deepEqual([(await m.said())!.code, (await m.said())!.detail, (await m.now()).generation], ['VOLUME_NOT_MOUNTED', CEPH_AWAY, 1]);

    // Ceph is back: the plugin's sweep seals the record by itself, and the kubelet's next try gets the sealed answer.
    const first = await m.now();
    const record = m.seal();
    m.w.advance(30_000);
    m.event(SEALED_ANSWER);
    assert.equal(await m.pass(), 'WAITING');
    assert.deepEqual(m.deletes().map((c) => c.name), [m.podName], 'the Pod is asked to stop');
    m.neverRan();
    assert.equal(await m.pass(), 'BACKOFF');
    const waiting = await m.now();
    assert.deepEqual([waiting.managementState, waiting.attempt, waiting.generation], ['REQUESTED', 1, 1]);
    assert.ok(waiting.nextAttemptAt! > m.w.now(), 'the ordinary backoff');
    const said = (await m.said())!;
    assert.equal(said.code, 'POD_RESTARTING_VOLUME_FAILED');
    assert.ok(said.message.endsWith(`Cause: ${CEPH_AWAY}`), said.message);

    await m.pastBackoff();
    const second = await m.placed(2);
    assert.notEqual(second.podUid, first.podUid);
    assert.equal(second.pvcUid, first.pvcUid);
    assert.deepEqual(m.w.cluster.object('daemonrecords', record.metadata.name), record, 'the sealed record is as the plugin left it');
    await m.comesUp();
    assert.equal(await m.pass(), 'READY');
    assert.deepEqual([...new Set(m.w.cluster.calls.filter((c) => c.kind === 'daemonrecords' || c.kind === 'configmaps').map((c) => c.op))], ['get']);
  });

  await run('(7g) Ceph away past the startup deadline: FAILED with the Pod kept, and the next generation on the slow retries once sealed', async () => {
    const m = await mounting();
    m.event(mountEvent('Unavailable', CEPH_AWAY));
    m.seal(cephAway);
    assert.equal(await m.pass(), 'WAITING');
    m.w.clock.ms = (await m.now()).startupDeadlineAt!.getTime() + 1;
    assert.equal(await m.pass(), 'FAILED');
    const failed = await m.now();
    assert.deepEqual([(await m.said())!.code, (await m.said())!.detail], ['STARTUP_TIMEOUT', CEPH_AWAY]);
    assert.equal(m.deletes().length, 0, 'NOT_STOPPED: the Pod stays');

    // Ceph is back and the plugin seals the record. The slow retry takes the runner up while work waits for it.
    m.seal();
    m.event(SEALED_ANSWER);
    const workspace = await db.workspace.create({ data: { ownerId: failed.ownerId, runnerId: failed.runnerId, targetRunnerId: failed.runnerId, name: `w-${randomUUID().slice(0, 6)}`, workDir: '/home/orbit/w' } });
    await db.session.create({
      data: { ownerId: failed.ownerId, creatorId: failed.ownerId, workspaceId: workspace.id, assignedRunnerId: failed.runnerId, title: 'Waiting', prompt: 'hello', provider: 'claude', turnState: 'QUEUED' },
    });
    const due = async () => void (m.w.clock.ms = (await m.now()).nextAttemptAt!.getTime() + 1);
    // Its first slow retry finds the generation sealed: the Pod is asked to stop, and that try ends FAILED.
    await due();
    assert.equal(await m.pass(), 'WAITING');
    assert.deepEqual([(await m.now()).managementState, (await m.said())!.code], ['STARTING', 'POD_RESTARTING_VOLUME_FAILED']);
    assert.deepEqual(m.deletes().map((c) => [c.name, c.gracePeriodSeconds! > 0]), [[m.podName, true]], 'the Pod is asked to stop, with its grace');
    m.neverRan();
    assert.equal(await m.pass(), 'FAILED');
    const refailed = (await m.said())!;
    assert.equal(refailed.code, 'POD_VOLUME_FAILED');
    assert.ok(refailed.message.endsWith(`Cause: ${CEPH_AWAY}`), refailed.message);
    assert.equal((await m.now()).generation, 1);
    // The next slow retry retires it through the gate, and the next generation starts.
    await due();
    const second = await m.placed(2);
    assert.notEqual(second.podUid, failed.podUid);
    await m.comesUp();
    let outcome = '';
    for (let i = 0; i < 4 && outcome !== 'READY'; i += 1) outcome = await m.pass();
    assert.equal(outcome, 'READY');
    assert.deepEqual([...new Set(m.w.cluster.calls.filter((c) => c.kind === 'daemonrecords' || c.kind === 'configmaps').map((c) => c.op))], ['get']);
  });
});
