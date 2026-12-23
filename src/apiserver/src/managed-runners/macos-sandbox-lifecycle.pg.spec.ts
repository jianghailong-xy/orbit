/**
 * macOS sandboxes (docs/macos-sandbox-plan.md §4, §5) over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from
 * empty, a fake Mac channel spoken to over real HTTP and WebSockets (test-support/fake-mac-channel.ts), a fake Kubernetes
 * namespace whose Pods pass the real admission, the real readiness and sweep, and a clock the test moves:
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/macos-sandbox-lifecycle.pg.spec.ts
 *
 *   (1) the owner's create, reset and stop: the row, the machine named after it, and nothing left on the Mac;
 *   (2) who and what is refused, with the English message, and nothing asked of the Mac;
 *   (3) a Mac with no free slot: the sandbox is QUEUED, in order, and starts when the slot frees;
 *   (4) a locked console: a create is refused, and one already accepted fails at its turn;
 *   (5) a create or a machine that fails says why, and a breach stops new creates until the canary passes;
 *   (6) a reset the Mac refuses, one that fails, and one a stop overtakes;
 *   (7) a create that is still going: another apiserver picks it up, and a stop ends it;
 *   (8) a Mac out of reach: LOST after five minutes, and its machine deleted once it is back;
 *   (9) Linux, Android and Windows creates while macOS is off, misconfigured, out of reach or queued;
 *  (10) the canary: it waits for a slot, gives way to sandboxes, and refuses a guest whose clock is off;
 *  (11) idle and TTL stops, and a command that keeps a sandbox from idling.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';

import { HttpException } from '@nestjs/common';
import { uuidToBase62 } from '@orbit/shared';
import type { ManagedSandbox, ManagedSandboxState, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { FakeMacChannel } from '../test-support/fake-mac-channel';
import { TEST_MACOS_DIGEST, testMacosProfile } from '../test-support/macos-sandbox-profile.fixture';
import { sandboxWorld, type SandboxWorldOptions } from '../test-support/sandbox-world';
import { parseMacosSection, type MacosSection } from './macos-sandbox-profile';
import type { SandboxCreateRequest } from './sandbox-lifecycle';

const URL = process.env.COORDINATOR_PG_URL;
const SECOND = 1_000;
const MINUTE = 60_000;
const CANARY_FAILED = 'CANARY_FAILED: probe targets still connect after 1m0s: 10.0.0.1:6443';

/** The refusal of `promise`: its status, code and message. */
async function refusal(promise: Promise<unknown>): Promise<[number, string, string]> {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof HttpException, String(error));
    const body = error.getResponse() as { code?: string; message?: string };
    return [error.getStatus(), body.code ?? '', body.message ?? ''];
  }
  return assert.fail('it was not refused');
}

test('macOS sandboxes: owner only, through the Mac channel, queued for a slot, and nothing to the other kinds', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  const db: PrismaClient = prismaClientFor(url);
  const macs: FakeMacChannel[] = [];
  t.after(async () => {
    for (const mac of macs) await mac.stop().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });
  await verifyCoordinatorPgIdentity(sql);

  /** A deployment with one Mac of `slots` slots, its owner, and its Mac proven unless told otherwise. */
  const environment = async (options: { slots?: number; proven?: boolean; section?: (owner: string, mac: FakeMacChannel) => MacosSection } & Omit<SandboxWorldOptions, 'macos'> = {}) => {
    const { slots = 1, proven = true, section, ...world } = options;
    const mac = await FakeMacChannel.start();
    macs.push(mac);
    mac.maxMachines = slots;
    const ownerId = (await db.user.create({ data: { email: `macos-owner-${mac.host.url.split(':')[2]}-${Date.now()}@example.invalid`, name: 'macos-owner' } })).id;
    const w = await sandboxWorld(db, { ...world, macos: section ? section(ownerId, mac) : testMacosProfile(ownerId, [mac.host]) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState, lifecycle = w.lifecycle): Promise<ManagedSandbox> => {
      for (let i = 0; i < 10 && (await row(id)).state !== state; i += 1) await lifecycle.advance(id);
      const last = await row(id);
      assert.equal(last.state, state, `${last.state} ${last.failure ?? ''}`);
      return last;
    };
    const create = (over: Partial<SandboxCreateRequest> = {}) => w.lifecycle.create({
      kind: 'MACOS', accountId: ownerId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'Run swift test', ...over,
    });
    const pass = async () => {
      const done = await w.lifecycle.queuePass();
      await w.readiness!.macos.afterQueuePass(); // the canary the pass let go, if any
      return done;
    };
    if (proven) {
      await w.readiness!.macos.refresh();
      assert.deepEqual(await w.readiness!.macos.proven(), ['mac-1'], JSON.stringify(w.logs));
      mac.creates.length = mac.deletes.length = mac.execs.length = 0;
    }
    return { ...w, mac, ownerId, row, drive, create, pass, macReadiness: w.readiness!.macos };
  };

  await t.test('(1) the owner creates one, resets it and stops it', async () => {
    const w = await environment();
    const made = await w.create({ ttlMinutes: 30 });
    assert.deepEqual(
      [made.kind, made.macosProfile, made.androidProfile, made.windowsProfile, made.state, made.imageDigest, made.pvcName, made.podName, made.macHost],
      ['MACOS', 'macos26-dev', null, null, 'STARTING', TEST_MACOS_DIGEST, null, `ms-${made.id}`, null]);
    assert.deepEqual([made.cpu, made.memoryMiB, made.reservedCpu, made.reservedMemoryMiB, made.reservedEphemeralMiB, made.reservedPods, made.reservedDiskGiB, made.diskGiB], [4000, 6144, 4000, 6144, 0, 1, 0, 0]);
    const ready = await w.drive(made.id, 'RUNNING');
    assert.deepEqual([ready.macHost, ready.hasRun, ready.stopsAt?.getTime()], ['mac-1', true, w.clock.now.getTime() + 30 * MINUTE]);
    assert.deepEqual([[...w.mac.machines.keys()], w.mac.creates], [[`ms-${made.id}`], [made.id]], 'one machine, asked for once');
    assert.equal(w.runPodOf(made.id), undefined, 'and no Pod');

    const reset = await w.lifecycle.beginReset(w.ownerId, made.id, null, 'a'.repeat(32));
    assert.equal((await w.lifecycle.beginReset(w.ownerId, made.id, null, 'a'.repeat(32))).id, reset.id, 'the same reset');
    assert.deepEqual(await refusal(w.lifecycle.beginReset(w.ownerId, made.id, null, 'b'.repeat(32))), [409, 'MACOS_RESET_IN_PROGRESS', 'This macOS sandbox is already resetting.']);
    const again = await w.drive(made.id, 'RUNNING');
    assert.deepEqual([again.stopsAt?.getTime(), again.stateDeadlineAt, w.mac.machines.get(`ms-${made.id}`)?.resetId], [ready.stopsAt?.getTime(), null, 'a'.repeat(32)]);
    const operation = await db.managedSandboxExec.findUniqueOrThrow({ where: { id: reset.id } });
    assert.deepEqual([operation.state, operation.exitCode], ['EXITED', 0]);
    assert.ok(w.mac.execs.every(([verb]) => verb === 'status' || verb === 'reset'), JSON.stringify(w.mac.execs));

    await w.lifecycle.stop(w.ownerId, made.id, 'OWNER');
    const gone = await w.drive(made.id, 'PURGED');
    assert.deepEqual([gone.stopReason, gone.purgeAt, gone.podName, gone.reservedPods], ['OWNER', null, null, 0]);
    assert.deepEqual([w.mac.machines.size, w.mac.deletes], [0, [made.id]]);
    assert.deepEqual(await refusal(w.lifecycle.wake({ accountId: w.ownerId, sandboxId: made.id, runsForSessionId: null })),
      [400, 'SANDBOX_MACOS_ACTION_UNSUPPORTED', 'macOS sandboxes are discarded on stop. Create a new macOS sandbox.']);

    // Seeded, it is SEEDING until its runner says the checkout is in.
    const seeded = await w.create({ seed: true });
    await w.drive(seeded.id, 'SEEDING');
    assert.equal((await w.lifecycle.seedEnded(w.ownerId, seeded.id, null)).state, 'RUNNING');
  });

  await t.test('(2) every refusal: its status, code and English message, and nothing asked of the Mac', async () => {
    const w = await environment();
    const other = await w.account();
    const admin = (await db.user.update({ where: { id: await w.account() }, data: { role: 'ADMIN' } })).id;
    for (const accountId of [other, admin]) {
      assert.deepEqual(await refusal(w.create({ accountId })), [403, 'MACOS_OWNER_ONLY', "macOS sandboxes are available only to this server's owner."]);
      assert.equal(await db.managedSandbox.count({ where: { accountId } }), 0, 'no row is written');
    }
    assert.deepEqual(await refusal(w.create({ profile: 'macos15-dev' })), [400, 'MACOS_PROFILE_UNKNOWN', 'The macOS profile is macos26-dev.']);
    for (const over of [{ imageRef: 'postgres:17' }, { cpuMillis: 4000 }, { memoryMiB: 8192 }, { diskGiB: 20 }]) {
      assert.deepEqual(await refusal(w.create(over)), [400, 'MACOS_PROFILE_FIXED', "A macOS sandbox's image and size come from its profile."]);
    }
    assert.deepEqual([w.mac.creates, w.mac.machines.size], [[], 0]);

    // Whether it is on is said to anyone; the state of the Macs only to the owner.
    w.mac.consoleLocked = true;
    await w.macReadiness.refresh();
    assert.equal((await refusal(w.create({ accountId: other })))[1], 'MACOS_OWNER_ONLY');
    assert.deepEqual(await refusal(w.create()), [503, 'CONSOLE_LOCKED', 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.']);

    const off = await environment({ proven: false, section: () => ({ enabled: false }) });
    assert.deepEqual(await refusal(off.create()), [403, 'MACOS_SANDBOX_DISABLED', 'macOS sandboxes are turned off on this deployment.']);
    const unproven = await environment({ proven: false });
    assert.deepEqual(await refusal(unproven.create()), [503, 'MACOS_HOST_UNAVAILABLE', 'No Mac is available for macOS sandboxes: it has not been checked since this server started.']);

    // The owner the profile names is asked again before a machine is made: here it changed after the create.
    const moved = await environment();
    const made = await moved.create();
    (moved.sandbox.macos as { ownerAccountId: string }).ownerAccountId = await moved.account();
    await moved.lifecycle.advance(made.id);
    const failed = await moved.row(made.id);
    assert.deepEqual([failed.state, failed.failure, moved.mac.creates], ['FAILED', "STARTING: macOS sandboxes are available only to this server's owner.", []]);
  });

  await t.test('(3) no free slot: QUEUED in order, with no limit of the account\'s own, and started when one frees', async () => {
    const w = await environment();
    const sessionId = await w.session(w.ownerId);
    const first = await w.create();
    await w.drive(first.id, 'RUNNING');
    w.later(SECOND);
    const second = await w.create({ runsForSessionId: sessionId });
    const waiting = await w.drive(second.id, 'QUEUED');
    assert.deepEqual([waiting.queueCause, waiting.queuedFrom, waiting.macHost, waiting.stateDeadlineAt], ['SCHEDULER', 'STARTING', null, null]);
    assert.match(w.told.at(-1)!.text, /is queued: Orbit Cloud has no room for it right now\. Position 1\./);
    w.later(SECOND);
    const third = await w.create();
    assert.deepEqual([third.state, third.queueCause, await w.lifecycle.queuePosition(third)], ['QUEUED', 'BEHIND', 2]);
    assert.equal(w.mac.creates.length, 1, 'the Mac was asked for none of them');

    w.later(MINUTE);
    assert.deepEqual((await w.pass()).moved, [], 'still no slot');
    assert.equal((await w.row(second.id)).state, 'QUEUED');
    await w.lifecycle.stop(w.ownerId, first.id, 'OWNER');
    await w.drive(first.id, 'PURGED');
    w.later(MINUTE);
    const passed = await w.pass();
    assert.deepEqual([passed.tried, passed.moved], [[second.id, third.id], [second.id]], 'the one that asked first');
    const started = await w.drive(second.id, 'RUNNING');
    assert.ok(started.queuedMs >= 2 * MINUTE, String(started.queuedMs));
    assert.equal((await w.row(third.id)).state, 'QUEUED');
    // A queued create that is stopped leaves nothing.
    await w.lifecycle.stop(w.ownerId, third.id, 'OWNER');
    await w.drive(third.id, 'PURGED');
    assert.deepEqual([...w.mac.machines.keys()], [`ms-${second.id}`]);
  });

  const LOCKED_FAILURE = 'STARTING: CONSOLE_LOCKED: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.';

  await t.test('(4) a locked console: a create is refused, and one already accepted fails at its turn', async () => {
    const w = await environment();
    const made = await w.create();
    w.mac.consoleLocked = true;
    await w.macReadiness.refresh();
    const failed = await w.drive(made.id, 'FAILED');
    assert.deepEqual([failed.failure, failed.reservedPods, w.mac.creates, w.mac.machines.size], [LOCKED_FAILURE, 0, [], 0]);
    assert.deepEqual(await refusal(w.create()), [503, 'CONSOLE_LOCKED', 'The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again.']);
    w.later(MINUTE);
    assert.deepEqual((await w.pass()).tried, []);

    w.mac.consoleLocked = false;
    await w.macReadiness.refresh();
    const again = await w.create();
    await w.drive(again.id, 'RUNNING');
    assert.deepEqual(w.mac.creates, [again.id]);
  });

  await t.test('(4b) STARTING fails when the channel answers CONSOLE_LOCKED to the create', async () => {
    const w = await environment();
    w.mac.createConsoleLocked = true;
    const started = await w.create();
    const failed = await w.drive(started.id, 'FAILED');
    assert.deepEqual([failed.failure, failed.reservedPods, w.mac.creates, w.mac.machines.size], [LOCKED_FAILURE, 0, [started.id], 0]);
  });

  await t.test('(4b2) CONSOLE_LOCKED on one Mac queues, then the sandbox runs on another unlocked Mac', async () => {
    const mac1 = await FakeMacChannel.start('mac-1');
    const mac2 = await FakeMacChannel.start('mac-2');
    macs.push(mac1, mac2);
    const ownerId = (await db.user.create({ data: { email: `macos-ch-${Date.now()}@example.invalid`, name: 'macos-ch' } })).id;
    const w = await sandboxWorld(db, { macos: testMacosProfile(ownerId, [mac1.host, mac2.host]) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState) => {
      for (let i = 0; i < 15 && (await row(id)).state !== state; i += 1) await w.lifecycle.advance(id);
      const last = await row(id);
      assert.equal(last.state, state, `${last.state} ${last.failure ?? ''}`);
      return last;
    };
    await w.readiness!.macos.refresh();
    mac1.creates.length = 0;
    mac2.creates.length = 0;
    mac1.createConsoleLocked = true;
    const blocked = await w.lifecycle.create({ kind: 'MACOS', accountId: ownerId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'channel lock on mac-1' });
    await drive(blocked.id, 'QUEUED');
    assert.deepEqual([(await row(blocked.id)).macHost, mac1.creates], [null, [blocked.id]]);
    mac1.createConsoleLocked = false;
    mac1.consoleLocked = true;
    await w.readiness!.macos.refresh();
    w.later(MINUTE);
    await w.lifecycle.queuePass();
    await w.readiness!.macos.afterQueuePass();
    await drive(blocked.id, 'RUNNING');
    assert.equal((await row(blocked.id)).macHost, 'mac-2');
  });

  await t.test('(4b3) CONSOLE_LOCKED on mac-1 queues when mac-2 is unlocked and full, then runs there', async () => {
    const mac1 = await FakeMacChannel.start('mac-1');
    const mac2 = await FakeMacChannel.start('mac-2');
    macs.push(mac1, mac2);
    mac1.maxMachines = mac2.maxMachines = 1;
    const ownerId = (await db.user.create({ data: { email: `macos-full-${Date.now()}@example.invalid`, name: 'macos-full' } })).id;
    const w = await sandboxWorld(db, { macos: testMacosProfile(ownerId, [mac1.host, mac2.host]) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState) => {
      for (let i = 0; i < 15 && (await row(id)).state !== state; i += 1) await w.lifecycle.advance(id);
      const last = await row(id);
      assert.equal(last.state, state, `${last.state} ${last.failure ?? ''}`);
      return last;
    };
    const create = () => w.lifecycle.create({ kind: 'MACOS', accountId: ownerId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'full mac-2' });
    mac1.consoleLocked = true;
    await w.readiness!.macos.refresh();
    const holder = await create();
    await drive(holder.id, 'RUNNING');
    assert.equal((await row(holder.id)).macHost, 'mac-2');
    mac1.consoleLocked = false;
    mac1.createConsoleLocked = true;
    await w.readiness!.macos.refresh();
    const waiting = await create();
    await drive(waiting.id, 'QUEUED');
    assert.equal((await row(waiting.id)).failure, null);
    await w.lifecycle.stop(ownerId, holder.id, 'OWNER');
    await drive(holder.id, 'PURGED');
    w.later(MINUTE);
    await w.lifecycle.queuePass();
    await w.readiness!.macos.afterQueuePass();
    await drive(waiting.id, 'RUNNING');
    assert.equal((await row(waiting.id)).macHost, 'mac-2');
  });

  await t.test('(4f) a queued sandbox is not failed when the Mac unlocked before readiness refreshes', async () => {
    const w = await environment();
    const first = await w.create();
    await w.drive(first.id, 'RUNNING');
    const waiting = await w.create();
    await w.drive(waiting.id, 'QUEUED');
    w.mac.consoleLocked = true;
    await w.macReadiness.refresh();
    w.mac.consoleLocked = false;
    w.later(MINUTE);
    await w.pass();
    assert.equal((await w.row(waiting.id)).state, 'QUEUED', 'refreshConsoleLocks saw the unlock');
    assert.equal((await w.row(waiting.id)).failure, null);
  });

  const MACOS_CANARY_INTERVAL = 600 * SECOND;

  await t.test('(4d) the canary waits on CONSOLE_LOCKED and leaves no machine behind', async () => {
    const w = await environment({ slots: 2 });
    const running = await w.create();
    await w.drive(running.id, 'RUNNING');
    const createsBefore = w.mac.creates.length;
    const deletesBefore = w.mac.deletes.length;
    w.later(MACOS_CANARY_INTERVAL + SECOND);
    w.mac.createConsoleLocked = true;
    await w.macReadiness.refresh();
    for (let i = 0; i < 120 && w.mac.creates.length <= createsBefore; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(w.mac.creates.length > createsBefore, 'the canary create reached the channel');
    const canaryId = w.mac.creates.at(-1)!;
    const canaryMachine = `ms-${canaryId}`;
    assert.ok(w.mac.deletes.length > deletesBefore, 'the canary machine was deleted');
    assert.equal(w.readiness!.macos!.ownsCanary('mac-1', canaryMachine), false);
    assert.equal(w.mac.machines.has(canaryMachine), false);
    assert.deepEqual(await w.readiness!.macos.proven(), ['mac-1'], 'the Mac is not failed');
    w.mac.createConsoleLocked = false;
    const afterLock = w.mac.creates.length;
    w.later(61 * SECOND);
    await w.macReadiness.refresh();
    for (let i = 0; i < 120 && w.mac.creates.length <= afterLock; i += 1) await new Promise((resolve) => setTimeout(resolve, 25));
    assert.ok(w.mac.creates.length > afterLock, 'a new canary create ran after the unlock');
    assert.deepEqual(await w.readiness!.macos.proven(), ['mac-1']);
  });

  await t.test('(4e) other no-room channel answers leave the sandbox QUEUED', async () => {
    const w = await environment();
    for (const refusal of [
      { status: 429, code: 'MACHINE_LIMIT', message: 'This Mac runs at most 1 machines.' },
      { status: 409, code: 'BAKE_IN_PROGRESS', message: 'A bake is running.' },
      { status: 507, code: 'DISK_FULL', message: 'The disk is full.' },
      { status: 409, code: 'STOPPING', message: 'The channel is stopping.' },
      { status: 503, code: 'VMS_UNKNOWN', message: 'VM state is unknown.' },
    ] as const) {
      w.mac.createFails = refusal;
      const made = await w.create();
      const queued = await w.drive(made.id, 'QUEUED');
      assert.equal(queued.queueCause, 'SCHEDULER');
      w.mac.createFails = null;
      await w.lifecycle.stop(w.ownerId, made.id, 'OWNER');
      await w.drive(made.id, 'PURGED');
    }
  });

  await t.test('(12) queue pass: Linux readiness refused still tries macOS and Android', async () => {
    const w = await environment({ kvm: true, slots: 2 });
    w.canary.outcome = CANARY_FAILED;
    w.later(11 * MINUTE);
    await w.sweepNow();
    assert.equal((await w.readiness!.refusal())?.code, 'SANDBOX_NETWORK_UNPROVEN');
    for (let i = 0; i < 30 && await w.readiness!.androidRefusal('api36-phone'); i += 1) {
      w.later(MINUTE);
      await w.sweepNow();
    }
    assert.equal(await w.readiness!.androidRefusal('api36-phone'), null, JSON.stringify(w.logs));
    const ownerId = w.ownerId;
    const dep = w.profile.environmentId;
    const now = w.clock.now;
    const [linuxId, androidId, macosId] = [randomUUID(), randomUUID(), randomUUID()];
    const base = { deploymentId: dep, state: 'QUEUED' as const, queuedFrom: 'STARTING' as const, queueCause: 'SCHEDULER' as const, queuedAt: now, requestedAt: now, reservedPods: 1, queuedMs: 0 };
    const pvc = `sb-${linuxId}`;
    await db.managedSandbox.createMany({ data: [
      { ...base, id: linuxId, accountId: ownerId, kind: 'LINUX', imageRef: 'postgres:17@sha256:' + 'a'.repeat(64), pvcName: pvc, cpu: 500, memoryMiB: 512, diskGiB: 1, reservedCpu: 500, reservedMemoryMiB: 512, reservedDiskGiB: 1, podName: `sandbox-${linuxId}-run` },
      { ...base, id: androidId, accountId: ownerId, kind: 'ANDROID', androidProfile: 'api36-phone', imageRef: 'orbit-sandbox:latest', pvcName: null, cpu: 500, memoryMiB: 512, diskGiB: 0, reservedCpu: 500, reservedMemoryMiB: 512, podName: `sandbox-${androidId}-run` },
      { ...base, id: macosId, accountId: ownerId, kind: 'MACOS', macosProfile: 'macos26-dev', imageRef: 'registry.example/macos26', pvcName: null, cpu: 4000, memoryMiB: 6144, diskGiB: 0, reservedCpu: 4000, reservedMemoryMiB: 6144, podName: `ms-${macosId}` },
    ] });
    await db.managedSandboxQueue.upsert({
      where: { deploymentId: dep },
      create: { deploymentId: dep, retryAt: w.clock.now },
      update: { retryAt: w.clock.now, passLeaseUntil: null, passBy: null },
    });
    const passed = await w.lifecycle.queuePass();
    assert.ok(passed.tried.includes(androidId) && passed.tried.includes(macosId), JSON.stringify(passed));
    assert.equal(passed.outcome, 'passed');
  });

  await t.test('(4c) two Macs: one locked leaves a queued sandbox waiting; both locked fails it', async () => {
    const mac1 = await FakeMacChannel.start('mac-1');
    const mac2 = await FakeMacChannel.start('mac-2');
    macs.push(mac1, mac2);
    mac1.consoleLocked = true;
    const ownerId = (await db.user.create({ data: { email: `macos-two-${Date.now()}@example.invalid`, name: 'macos-two' } })).id;
    const w = await sandboxWorld(db, { macos: testMacosProfile(ownerId, [mac1.host, mac2.host]) });
    const row = (id: string) => db.managedSandbox.findUniqueOrThrow({ where: { id } });
    const drive = async (id: string, state: ManagedSandboxState) => {
      for (let i = 0; i < 10 && (await row(id)).state !== state; i += 1) await w.lifecycle.advance(id);
      const last = await row(id);
      assert.equal(last.state, state, `${last.state} ${last.failure ?? ''}`);
      return last;
    };
    const pass = async () => {
      const done = await w.lifecycle.queuePass();
      await w.readiness!.macos.afterQueuePass();
      return done;
    };
    const create = () => w.lifecycle.create({ kind: 'MACOS', accountId: ownerId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'Two Macs' });
    await w.readiness!.macos.refresh();
    assert.deepEqual(await w.readiness!.macos.proven(), ['mac-2']);
    const first = await create();
    await drive(first.id, 'RUNNING');
    assert.equal((await row(first.id)).macHost, 'mac-2');
    const waiting = await create();
    await drive(waiting.id, 'QUEUED');
    w.later(MINUTE);
    await pass();
    assert.equal((await row(waiting.id)).state, 'QUEUED', 'mac-2 still has no slot, not every Mac locked');
    mac2.consoleLocked = true;
    await w.readiness!.macos.refresh();
    w.later(MINUTE);
    await pass();
    await drive(waiting.id, 'FAILED');
    assert.equal((await row(waiting.id)).failure, LOCKED_FAILURE);
  });

  await t.test('(5) a machine that fails says why, and a breach holds new creates until the canary passes', async () => {
    const w = await environment();
    w.mac.createFails = { status: 502, code: 'BOOT_TIMEOUT', message: 'The guest did not answer within 60 seconds.' };
    const slow = await w.create();
    const failed = await w.drive(slow.id, 'FAILED');
    assert.deepEqual([failed.failure, failed.networkBreachAt, failed.reservedPods], ['STARTING: BOOT_TIMEOUT: The guest did not answer within 60 seconds.', null, 0]);
    w.mac.createFails = null;

    const run = await w.create();
    await w.drive(run.id, 'RUNNING');
    w.mac.fail(run.id, { reason: 'AGENT_OFFLINE', message: 'The guest agent stopped answering.' });
    const lost = await w.drive(run.id, 'PURGED');
    assert.deepEqual([lost.stopReason, lost.failure, w.mac.machines.size], ['LOST', 'The macOS supervisor ended: AGENT_OFFLINE: The guest agent stopped answering.', 0]);

    w.later(SECOND);
    const open = await w.create();
    await w.drive(open.id, 'RUNNING');
    w.later(SECOND);
    w.mac.fail(open.id, { reason: 'NETWORK_UNCONFINED', message: 'The guest reached 192.168.1.1.' });
    const breached = await w.drive(open.id, 'PURGED');
    assert.deepEqual([breached.stopReason, breached.networkBreachAt?.getTime()], ['NETWORK_UNCONFINED', w.clock.now.getTime()]);
    assert.deepEqual(await refusal(w.create()), [503, 'MACOS_READINESS_UNPROVEN', `macOS sandboxes are not proven safe right now: sandbox ${open.id} on the Mac mac-1 reached a private address.`]);
    assert.equal(await w.readiness!.windowsRefusal('win11-dev').then((r) => r?.code), 'WINDOWS_SANDBOX_DISABLED', 'and says nothing of another kind');
    w.later(2 * MINUTE);
    await w.macReadiness.refresh();
    assert.equal((await w.create()).state, 'STARTING');
  });

  await t.test('(6) a reset the Mac refuses, one that fails, and one a stop overtakes', async () => {
    const w = await environment();
    const exitOf = async (id: string) => (await db.managedSandboxExec.findUniqueOrThrow({ where: { id } })).exitCode;
    const made = await w.create();
    await w.drive(made.id, 'RUNNING');
    w.mac.consoleLocked = true;
    const locked = await w.lifecycle.beginReset(w.ownerId, made.id, null, '1'.repeat(32));
    const on = await w.drive(made.id, 'RUNNING');
    assert.deepEqual([await exitOf(locked.id), on.failure, w.mac.machines.get(`ms-${made.id}`)?.ready], [1, null, true], 'nothing was lost, and it runs on');
    w.mac.consoleLocked = false;

    // A step waits two seconds for a reset and leaves it going; a stop meanwhile wins.
    w.mac.hold = true;
    const held = await w.lifecycle.beginReset(w.ownerId, made.id, null, '2'.repeat(32));
    await w.lifecycle.advance(made.id);
    assert.deepEqual([(await w.row(made.id)).state, w.mac.machines.get(`ms-${made.id}`)?.phase], ['STOPPING', 'resetting']);
    await w.lifecycle.stop(w.ownerId, made.id, 'OWNER');
    w.mac.letGo();
    const stopped = await w.drive(made.id, 'PURGED');
    assert.deepEqual([stopped.stopReason, await exitOf(held.id), w.mac.machines.size], ['OWNER', null, 0]);

    const next = await w.create();
    await w.drive(next.id, 'RUNNING');
    w.mac.resetFails = { reason: 'RESET_FAILED', message: 'The reset could not restore and re-prove the machine.' };
    const broken = await w.lifecycle.beginReset(w.ownerId, next.id, null, '3'.repeat(32));
    const lost = await w.drive(next.id, 'PURGED');
    assert.deepEqual([lost.stopReason, lost.failure, await exitOf(broken.id)], ['LOST', 'The macOS supervisor ended: RESET_FAILED: The reset could not restore and re-prove the machine.', 1]);
  });

  await t.test('(7) a create still going is picked up by another apiserver, and a stop ends it', async () => {
    const w = await environment({ slots: 2 });
    w.mac.hold = true;
    const made = await w.create();
    const stopped = await w.create();
    await Promise.all([w.lifecycle.advance(made.id), w.lifecycle.advance(stopped.id)]);
    assert.deepEqual([(await w.row(made.id)).state, w.mac.machines.get(`ms-${made.id}`)?.phase], ['STARTING', 'starting']);
    // This one never sent a create: it reads the machine by name.
    const second = await sandboxWorld(db, { sameDeploymentAs: w });
    await second.lifecycle.advance(made.id);
    assert.equal(w.mac.creates.length, 2, 'and asks for no second one');
    await w.lifecycle.stop(w.ownerId, stopped.id, 'OWNER');
    await w.drive(stopped.id, 'PURGED');
    w.mac.letGo();
    await w.drive(made.id, 'RUNNING', second.lifecycle);
    assert.deepEqual([...w.mac.machines.keys()], [`ms-${made.id}`]);
    assert.equal((await w.row(stopped.id)).failure, null);
  });

  await t.test('(8) a Mac out of reach: LOST after five minutes, and its machine deleted once it is back', async () => {
    const w = await environment();
    const made = await w.create();
    await w.drive(made.id, 'RUNNING');
    await w.mac.down();
    for (let i = 0; i < 9; i += 1) {
      await assert.rejects(w.lifecycle.advance(made.id), /did not answer/);
      assert.equal((await w.row(made.id)).state, 'RUNNING', 'a silence proves nothing yet');
      w.later(30 * SECOND);
    }
    w.later(30 * SECOND);
    const lost = await w.drive(made.id, 'PURGED');
    assert.deepEqual([lost.stopReason, lost.failure], ['LOST', 'Its machine is gone: its Mac restarted or stopped answering.']);
    await w.sweepNow();
    await w.mac.up();
    assert.equal(w.mac.machines.size, 1, 'the Mac still runs it');
    assert.deepEqual((await w.sweepNow()).orphanPodsDeleted, []);
    w.later(11 * MINUTE);
    assert.deepEqual((await w.sweepNow()).orphanPodsDeleted, [`ms-${made.id}`]);
    assert.deepEqual(w.mac.deletes, [made.id]);
  });

  const invalid = (owner: string, mac: FakeMacChannel) => parseMacosSection({ ...testMacosProfile(owner, [mac.host]), hosts: [{ ...mac.host, url: 'http://example.com' }] });
  const broken: Array<[string, (owner: string, mac: FakeMacChannel) => MacosSection, string]> = [
    ['off', () => ({ enabled: false }), 'MACOS_SANDBOX_DISABLED'],
    ['misconfigured', invalid, 'MACOS_PROFILE_INVALID'],
    ['out of reach', (owner, mac) => testMacosProfile(owner, [mac.host]), 'MACOS_HOST_UNAVAILABLE'],
  ];
  for (const [how, section, code] of broken) {
    await t.test(`(9) Linux, Android and Windows creates run while macOS is ${how}`, async () => {
      const w = await environment({ proven: false, kvm: true, section });
      await w.mac.down();
      if (how === 'out of reach') {
        // One accepted while the Mac answered waits in the queue meanwhile, ahead of every other request.
        await db.managedSandbox.create({ data: { accountId: w.ownerId, deploymentId: w.profile.environmentId, kind: 'MACOS', macosProfile: 'macos26-dev', imageRef: 'registry.example/macos26', cpu: 4000, memoryMiB: 6144, diskGiB: 0,
          state: 'QUEUED', queuedFrom: 'STARTING', queueCause: 'SCHEDULER', queuedAt: w.clock.now, requestedAt: new Date(w.clock.now.getTime() - MINUTE), reservedPods: 1, reservedCpu: 4000, reservedMemoryMiB: 6144 } });
      }
      await w.sweepNow();
      const deadline = Date.now() + 20_000;
      while (await w.readiness!.androidRefusal('api36-phone') || await w.readiness!.windowsRefusal('win11-dev') || await w.readiness!.refusal()) {
        assert.ok(Date.now() < deadline, JSON.stringify(w.logs));
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const refused = await refusal(w.create());
      assert.equal(refused[1], code, refused[2]);
      if (how === 'misconfigured') assert.deepEqual(refused, [503, code, 'macOS sandboxes are misconfigured: sandbox.macos.hosts[0].url: must use https, or name a private IPv4 address.']);

      const linux = await w.running(w.ownerId, null);
      assert.equal(linux.state, 'RUNNING');
      for (const kind of ['ANDROID', 'WINDOWS'] as const) {
        const made = await w.create({ kind });
        assert.equal(made.state, 'STARTING', kind);
        await w.drive(made.id, 'RUNNING');
      }
      // Room for a queued Linux one is found by the pass, whatever waits for a Mac.
      w.cluster.resourceQuota = { name: 'sandbox', hard: { persistentvolumeclaims: 1 } };
      const queued = await w.create({ kind: 'LINUX', imageRef: 'postgres:17' });
      await w.drive(queued.id, 'QUEUED');
      w.cluster.resourceQuota = undefined;
      w.later(MINUTE);
      const passed = await w.lifecycle.queuePass();
      assert.deepEqual([passed.outcome, passed.moved], ['passed', [queued.id]]);
      const swept = await w.sweepNow();
      assert.deepEqual(swept.stopped, []);
    });
  }

  await t.test('(10) the canary waits for a slot, gives way to sandboxes, and refuses a guest whose clock is off', async () => {
    const w = await environment();
    const made = await w.create();
    await w.drive(made.id, 'RUNNING');
    // Another apiserver starts while the only slot is taken: its canary waits, and its creates are queued at the call.
    const second = await sandboxWorld(db, { sameDeploymentAs: w });
    await second.readiness!.macos.refresh();
    assert.equal(await second.readiness!.macos.refusal(), null);
    const queued = await second.lifecycle.create({ kind: 'MACOS', accountId: w.ownerId, createdBySessionId: null, runsForSessionId: null, createdByRunnerId: null, purpose: 'Wait for the canary' });
    assert.deepEqual([queued.state, queued.queueCause], ['QUEUED', 'BEHIND']);
    assert.equal(w.mac.machines.size, 1, 'the canary made nothing');
    // A proven Mac's canary, due again, gives way to it.
    w.later(20 * MINUTE);
    await w.macReadiness.refresh();
    assert.deepEqual(w.mac.creates, [made.id]);
    // The slot frees: the second server's canary runs in it, and then the sandbox.
    await w.lifecycle.stop(w.ownerId, made.id, 'OWNER');
    await w.drive(made.id, 'PURGED');
    await second.readiness!.macos.afterQueuePass();
    assert.equal(w.mac.creates.length, 2);
    assert.equal(w.mac.machines.size, 0, 'the canary is deleted');
    w.later(MINUTE);
    assert.deepEqual((await second.lifecycle.queuePass()).moved, [queued.id]);
    await w.drive(queued.id, 'RUNNING', second.lifecycle);

    const skewed = await environment({ proven: false });
    skewed.mac.skewMs = 60_000;
    await skewed.macReadiness.refresh();
    const [status, code, message] = await refusal(skewed.create());
    assert.deepEqual([status, code], [503, 'MACOS_READINESS_UNPROVEN']);
    assert.match(message, /^macOS sandboxes are not proven safe right now: the canary of the Mac mac-1 failed: its clock is \d+\.\d s off\.$/);
    assert.equal(skewed.mac.machines.size, 0);
  });

  await t.test('(11) an idle one and one past its TTL are stopped, and a command keeps one from idling', async () => {
    const w = await environment({ slots: 2 });
    const sessionId = await w.session(w.ownerId);
    const [idle, busy] = [await w.create({ runsForSessionId: sessionId }), await w.create({ ttlMinutes: 60 })];
    await w.drive(idle.id, 'RUNNING');
    await w.drive(busy.id, 'RUNNING');
    const exec = await w.lifecycle.macs.exec('mac-1', `ms-${busy.id}`, { command: ['run', '--frames'], stdin: true });
    const record = Buffer.from(JSON.stringify({ argv: ['sleep', '9999'] }));
    const head = Buffer.alloc(5);
    head[0] = 3;
    head.writeUInt32BE(record.length, 1);
    await exec.write(Buffer.concat([head, record]));
    const machineStatus = async () => await w.lifecycle.supervisorStatus(`ms-${busy.id}`, 'MACOS', 'mac-1');
    for (let i = 0; i < 100 && w.mac.runs.length === 0; i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(await machineStatus(), { state: 'confined', breaches: [], commandsRunning: 1, attached: 0, mounts: [] });
    w.later(11 * MINUTE);
    await w.sweepNow();
    assert.match(w.told.at(-1)!.text, new RegExp(`^Sandbox ${uuidToBase62(idle.id)} has been idle since .* The machine is discarded on stop\\.$`));
    assert.equal((await w.row(busy.id)).lastActiveAt?.getTime(), w.clock.now.getTime());
    w.later(5 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: idle.id, reason: 'IDLE' }]);
    w.later(45 * MINUTE);
    assert.deepEqual((await w.sweepNow()).stopped, [{ id: busy.id, reason: 'TTL' }]);
    exec.close();
  });
});
