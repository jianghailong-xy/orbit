/**
 * No Pod is created, no image roll started and no Update Now acted on while live apiserver processes pin different runner
 * images (docs/managed-runner-image-skew-plan.md, S3). Two managers on one database, each with its own profile and an `imageAgreement` bound to its
 * own image, as the runtime builds them on Kubernetes: process A pins the world's image, process B a new one. The
 * processes are real ControlPlaneLeaders, whose connection holds the advisory lock that is liveness, with the rows
 * their presence would write inserted by hand. The in-memory Kubernetes namespace with the admission guard installed,
 * over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from empty; the clock is the test's, the liveness
 * Postgres's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-image-skew.pg.spec.ts
 *
 *   (1) a restart already in STARTING, its deadline running, when a peer pinning another image appears: neither
 *       manager creates; it waits RUNNER_IMAGE_SKEW with no deadline, past the old one without STARTUP_TIMEOUT, its
 *       attempt and restart reason unchanged, its revision bumped once; within one pass of the peer's lock going it
 *       creates, POD_RESTARTING again, with a fresh deadline, and is READY;
 *   (2) a peer whose row is NULL (a release before the pin) holds the new side's creates; the NULL peer itself, an
 *       old binary with no gate, creates;
 *   (3) VOLUME_IN_USE to RUNNER_IMAGE_SKEW and back keeps the restart reason and no deadline;
 *   (4) an agreement read that throws creates nothing and writes nothing;
 *   (5) the error line after 10 minutes of standing skew on the test clock, and once more an hour later;
 *   (6) a manager whose own leader has dropped its lock still holds while the peer lives;
 *   (7) a READY runner of a previous image is not rolled while a peer disagrees, its lastError and revision unchanged,
 *       and is rolled once the peer's lock goes;
 *   (8) a Pod the new-pin manager made is not rolled back by the old-pin manager while both processes live;
 *   (9) a pending Update Now during skew: not completed on an instance of this manager's pin (9a), not rolled when
 *       idle (9b), and a busy runner's Pod not stopped (9c); each goes on once the skew is over;
 *   (10) a manager whose own leader has dropped its lock rolls nothing while the peer lives;
 *   (11) with no mapping STARTING, the error line still comes, after 10 minutes and once an hour: met only by the roll
 *       gate of a READY runner (11a) or by a pending Update Now (11b), the row unchanged; an agreeing read resets the
 *       timer, so a new skew waits another 10 minutes (11c);
 *   (12) the update-available columns (current_image_sha, current_image_version, image_outdated_since) of a READY runner
 *       are not rewritten by either manager while the processes disagree, however their leases alternate, and settle to
 *       the remaining process's view within one pass of the peer's lock going.
 *
 * Not destructive: every row belongs to a user this run creates, and each world has a pool of its own;
 * `apiserver_process` is emptied before each case, in the run's own database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { APISERVER_PROCESS_LOCK_PREFIX, ControlPlaneLeader } from '../realtime/control-plane-leader';
import { installManagedRunnerAdmission } from '../test-support/managed-runner-admission.fixture';
import { IDLE, managedRunnerWorld, type ManagedRunnerWorld } from '../test-support/managed-runner-world';
import type { PersistentVolumeClaim, Pod } from './kube-client';
import { podImages } from './managed-runner-admission';
import { runnerImageAgreement } from './managed-runner-image-agreement';
import { ManagedRunnerManager, type ManagedRunnerManagerOptions, type ReconcileOutcome } from './managed-runner-manager';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { managedPodName } from './managed-runner-resources';
import { managedRunnerHeartbeat } from './managed-runner-sleep';

const URL = process.env.COORDINATOR_PG_URL;
const NEW_IMAGE = `registry.invalid/orbit-cloud-runner@sha256:${'c'.repeat(64)}`;
const BUSY = { activeTurns: 1 };
const SKEW_MESSAGE = 'A new version of Orbit is being deployed, so this runner starts once it is in place.';

type Agreement = ReturnType<typeof runnerImageAgreement>;

async function until(what: string, holds: () => boolean | Promise<boolean>, withinMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!(await holds())) {
    assert.ok(Date.now() - started < withinMs, `${what}: not within ${withinMs} ms`);
    await sleep(25);
  }
}

const codeOf = (m: ManagedRunner) => (m.lastError as { code?: string } | null)?.code ?? null;
const restartOf = (m: ManagedRunner) => (m.lastError as { restart?: { code?: string } } | null)?.restart?.code ?? null;

test('nothing is created, rolled or updated while live apiserver processes pin different runner images', { skip: !URL, concurrency: 1, timeout: 600_000 }, async (t) => {
  const url = URL!;
  assertCoordinatorPgUrlIsIsolated(url);
  const sql = new Client({ connectionString: url, connectionTimeoutMillis: 5_000 });
  await sql.connect();
  await verifyCoordinatorPgIdentity(sql);
  const db: PrismaClient = prismaClientFor(url);
  const prisma = db as unknown as PrismaService;
  const leaders: ControlPlaneLeader[] = [];
  t.after(async () => {
    for (const leader of leaders) await leader.onModuleDestroy().catch(() => undefined);
    await db.$disconnect().catch(() => undefined);
    await sql.end().catch(() => undefined);
  });

  t.beforeEach(async () => {
    for (const leader of leaders.splice(0)) await leader.onModuleDestroy().catch(() => undefined);
    await db.$executeRaw`DELETE FROM "apiserver_process"`;
  });

  const holdsLock = async (id: string) => {
    const { rows: [row] } = await sql.query<{ held: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM pg_locks l
                       WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
                         AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)) AS "held"`,
      [APISERVER_PROCESS_LOCK_PREFIX + id],
    );
    return row.held;
  };

  /** A live apiserver process: its leader holds its lock, and its row says the image it pins. */
  async function apiserver(image: string | null): Promise<ControlPlaneLeader> {
    const leader = new ControlPlaneLeader({ databaseUrl: url, processId: randomUUID(), pollMs: 100 });
    leaders.push(leader);
    await leader.tick();
    await until('the process holds its lock', () => holdsLock(leader.processId));
    await db.$executeRaw`
      INSERT INTO "apiserver_process" ("id", "started_at", "seen_at", "runner_image")
      VALUES (${leader.processId}::uuid, now(), now(), ${image})`;
    return leader;
  }

  /** The process stops: its leader lets its lock go. */
  async function gone(leader: ControlPlaneLeader): Promise<void> {
    await leader.onModuleDestroy();
    await until('the lock is let go', async () => !(await holdsLock(leader.processId)));
  }

  /**
   * A manager as the runtime builds one on Kubernetes, over `profile`, its agreement read bound to that profile's
   * image (or to `agreement`). Built from a variable, so that it compiles against a manager without the option.
   */
  function managerOf(w: ManagedRunnerWorld, profile: ManagedRunnerProfile, holder: string, opts: { logs?: string[]; agreement?: () => Agreement } = {}) {
    const logs = opts.logs;
    const options: ManagedRunnerManagerOptions & { imageAgreement?: () => Agreement } = {
      holder,
      now: w.now,
      random: () => 0.5,
      ownLocationOnly: true,
      log: { warn: (line: string) => void logs?.push(`warn ${line}`), error: (line: string) => void logs?.push(`error ${line}`) },
      imageAgreement: opts.agreement ?? (() => runnerImageAgreement(prisma, profile.runner.image)),
    };
    return new ManagedRunnerManager(prisma, w.cluster.client(), profile, options);
  }

  /** One world, with process A on its own image and process B's profile pinning NEW_IMAGE. */
  function setup(label: string) {
    const w = managedRunnerWorld(db);
    const profileB: ManagedRunnerProfile = { ...w.profile, runner: { ...w.profile.runner, image: NEW_IMAGE } };
    const logsA: string[] = [];
    const logsB: string[] = [];
    const a = managerOf(w, w.profile, `${label}-process-a`, { logs: logsA });
    const b = managerOf(w, profileB, `${label}-process-b`, { logs: logsB });
    const creates = () => w.cluster.count('create', 'pods');
    const claimOf = (m: ManagedRunner) => w.cluster.object<PersistentVolumeClaim>('persistentvolumeclaims', m.pvcName)!;
    const imagesOf = (m: ManagedRunner) => podImages(w.cluster.object<Pod>('pods', managedPodName(m.runnerId)));
    return { w, profileB, a, b, logsA, logsB, creates, claimOf, imagesOf };
  }

  /** A READY runner whose Pod has crashed: REQUESTED, POD_RESTARTING, its next attempt due now. */
  async function crashed(w: ManagedRunnerWorld, label: string): Promise<ManagedRunner> {
    const { ownerId, mapping } = await w.readyRunner(label);
    w.cluster.stopPod(managedPodName(mapping.runnerId), 1);
    assert.equal(await w.primary.reconcile(mapping.id), 'BACKOFF');
    const down = await w.mappingOf(ownerId);
    assert.deepEqual([down.managementState, codeOf(down)], ['REQUESTED', 'POD_RESTARTING']);
    w.clock.ms = down.nextAttemptAt!.getTime() + 1;
    return down;
  }

  /**
   * The crashed runner's restart in STARTING with its startup deadline running and no Pod: the create of its first
   * pass could not reach the API server (nothing spent), with no other process alive.
   */
  async function startingWithDeadline(w: ManagedRunnerWorld, manager: ManagedRunnerManager, label: string): Promise<ManagedRunner> {
    const down = await crashed(w, label);
    w.cluster.inject({ op: 'create', kind: 'pods', mode: 'unreachable' });
    assert.equal(await manager.reconcile(down.id), 'BACKOFF');
    const starting = await w.mappingOf(down.ownerId);
    assert.deepEqual(
      { state: starting.managementState, podUid: starting.podUid, deadline: !!starting.startupDeadlineAt, attempt: starting.attempt, restart: restartOf(starting) },
      { state: 'STARTING', podUid: null, deadline: true, attempt: down.attempt, restart: 'POD_RESTARTING' },
      'set up: STARTING with no Pod, its deadline running',
    );
    w.clock.ms = starting.nextAttemptAt!.getTime() + 1;
    return starting;
  }

  /** Drive with `manager` until READY, heartbeating a Pod that starts. */
  async function toReady(w: ManagedRunnerWorld, manager: ManagedRunnerManager, ownerId: string): Promise<ReconcileOutcome[]> {
    const outcomes: ReconcileOutcome[] = [];
    for (let i = 0; i < 20 && outcomes.at(-1) !== 'READY' && outcomes.at(-1) !== 'FAILED'; i += 1) {
      const after = await w.mappingOf(ownerId);
      if (after.podUid && after.managementState === 'STARTING') {
        w.advance(1_000);
        await w.heartbeat(after.runnerId);
      }
      outcomes.push(await manager.reconcile(after.id));
    }
    return outcomes;
  }

  /** An idle report from the runner, then one pass of `manager`. */
  async function idlePass(w: ManagedRunnerWorld, manager: ManagedRunnerManager, m: ManagedRunner, workload: Partial<typeof IDLE> = {}): Promise<ReconcileOutcome> {
    w.advance(1_000);
    await w.heartbeat(m.runnerId, workload);
    return manager.reconcile(m.id);
  }

  /** What a roll, an Update Now or their completion would change on the mapping, and the reason the owner is told. */
  async function acted(w: ManagedRunnerWorld, ownerId: string) {
    const m = await w.mappingOf(ownerId);
    return {
      state: m.managementState, desired: m.desiredState, lastError: m.lastError, revision: m.revision, rollTo: m.imageRollTo,
      stopRequested: m.stopRequestedAt, updateCompleted: m.updateCompletedAt, generation: m.generation, podUid: m.podUid,
    };
  }

  /** The owner's Update Now pending on a READY mapping, as ManagedRunnerService.updateNow records it. */
  async function updateNow(w: ManagedRunnerWorld, m: ManagedRunner, interruptTurns: boolean): Promise<void> {
    await db.managedRunner.update({
      where: { id: m.id },
      data: { updateRequestedAt: w.now(), updateRequestedBy: m.ownerId, updateInterruptTurns: interruptTurns, revision: { increment: 1 } },
    });
  }

  /** A READY runner on a previous image to `b`, and a live peer pinning the image it was made from. */
  async function readyUnderSkew(label: string) {
    const world = setup(label);
    const { w, profileB } = world;
    const { ownerId, mapping } = await w.readyRunner(label);
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const peer = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    const errors = () => world.logsB.filter((line) => line.startsWith('error ') && line.includes('managed runners: RUNNER_IMAGE_SKEW since'));
    /** An idle report and one pass of `b`, `afterMs` of the test's clock after the last. */
    const pass = async (afterMs: number) => {
      w.advance(afterMs - 1_000);
      assert.equal(await idlePass(w, world.b, mapping), 'READY');
    };
    return { ...world, ownerId, mapping, peer, errors, pass };
  }

  /** Passes over a standing skew: the error line at 10 minutes and once an hour later, and the row as it was. */
  async function standingOnReady({ w, ownerId, errors, pass }: Awaited<ReturnType<typeof readyUnderSkew>>) {
    const before = await acted(w, ownerId);
    await pass(1_000);
    await pass(9 * 60_000);
    assert.equal(errors().length, 0, 'not before 10 minutes');
    await pass(60_000);
    assert.equal(errors().length, 1, 'at 10 minutes');
    await pass(30 * 60_000);
    await pass(29 * 60_000);
    assert.equal(errors().length, 1, 'not again within the hour');
    await pass(60_000);
    assert.equal(errors().length, 2, 'once more an hour later');
    await pass(60_000);
    assert.equal(errors().length, 2, 'and no more');
    assert.deepEqual(await acted(w, ownerId), before, 'the row as it was: no reason, the same revision');
  }

  await t.test('(1) a restart in STARTING when a peer pinning another image appears waits RUNNER_IMAGE_SKEW, then goes on with a fresh deadline within one pass of the peer going', async () => {
    const { w, profileB, a, b, logsA, logsB, creates, imagesOf } = setup('skew');
    const starting = await startingWithDeadline(w, b, 'skew');
    const oldDeadline = starting.startupDeadlineAt!;

    // The deploy's overlap: -next (B) beside the old process (A), each with its own pin.
    const processA = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    const made = creates();

    assert.equal(await b.reconcile(starting.id), 'WAITING', 'the new process waits');
    const waiting = await w.mappingOf(starting.ownerId);
    assert.deepEqual(
      {
        state: waiting.managementState, code: codeOf(waiting), message: (waiting.lastError as { message?: string }).message,
        restart: restartOf(waiting), deadline: waiting.startupDeadlineAt, attempt: waiting.attempt, nextAttemptAt: waiting.nextAttemptAt,
        podUid: waiting.podUid, revision: waiting.revision,
      },
      {
        state: 'STARTING', code: 'RUNNER_IMAGE_SKEW', message: SKEW_MESSAGE,
        restart: 'POD_RESTARTING', deadline: null, attempt: starting.attempt, nextAttemptAt: starting.nextAttemptAt,
        podUid: null, revision: starting.revision + 1,
      },
      'no Pod, no deadline, the attempt, retry time and restart reason left alone; one revision',
    );
    assert.equal(creates(), made, 'no Pod create was sent');
    assert.equal((await w.service.status(starting.ownerId)).reason?.code, 'RUNNER_IMAGE_SKEW', 'the owner is told why');
    assert.deepEqual(logsB.filter((line) => line.includes('RUNNER_IMAGE_SKEW')).map((line) => line.split(' ')[0]), ['warn'], 'one warning on entering');
    assert.ok(logsB.find((line) => line.includes('RUNNER_IMAGE_SKEW'))!.includes(`${processA.processId} (${w.profile.runner.image})`), 'it names the peer and its pin');

    // Past the deadline it had: still waiting, not failed STARTUP_TIMEOUT, and the old process holds too.
    w.clock.ms = oldDeadline.getTime() + 60_000;
    for (const [name, manager] of [['B', b], ['A', a], ['B', b]] as const) {
      assert.equal(await manager.reconcile(starting.id), 'WAITING', `process ${name} waits`);
    }
    const still = await w.mappingOf(starting.ownerId);
    assert.deepEqual(
      { state: still.managementState, code: codeOf(still), restart: restartOf(still), deadline: still.startupDeadlineAt, attempt: still.attempt, revision: still.revision },
      { state: 'STARTING', code: 'RUNNER_IMAGE_SKEW', restart: 'POD_RESTARTING', deadline: null, attempt: starting.attempt, revision: waiting.revision },
      'passes that look again write nothing',
    );
    assert.equal(creates(), made, 'neither process created a Pod');
    assert.equal(logsB.filter((line) => line.startsWith('warn ') && line.includes('RUNNER_IMAGE_SKEW')).length, 1, 'said once by B');
    assert.equal(logsA.filter((line) => line.startsWith('warn ') && line.includes('RUNNER_IMAGE_SKEW')).length, 0, 'A found it already waiting');

    // The old process stops; the gateway points at B, whose pin the webhook now answers with.
    await gone(processA);
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const at = w.now();
    assert.equal(await b.reconcile(starting.id), 'WAITING', 'one pass');
    const resumed = await w.mappingOf(starting.ownerId);
    assert.deepEqual(
      { state: resumed.managementState, code: codeOf(resumed), deadline: resumed.startupDeadlineAt?.getTime(), attempt: resumed.attempt, made: !!resumed.podUid, creates: creates() },
      { state: 'STARTING', code: 'POD_RESTARTING', deadline: at.getTime() + w.profile.lifecycle.startupDeadlineSeconds * 1000, attempt: starting.attempt, made: true, creates: made + 1 },
      'within one pass of the peer going: created, the restart reason back, a fresh deadline',
    );
    assert.deepEqual(imagesOf(resumed).every((image) => image === NEW_IMAGE), true, 'on the new pin');
    const outcomes = await toReady(w, b, starting.ownerId);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
  });

  await t.test('(2) a peer whose row is NULL holds the new side\'s creates; the NULL peer itself, with no gate, creates', async () => {
    const { w, b, creates } = setup('null');
    const down = await crashed(w, 'null');
    await apiserver(null);
    await apiserver(NEW_IMAGE);
    const made = creates();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    const waiting = await w.mappingOf(down.ownerId);
    assert.deepEqual(
      { state: waiting.managementState, code: codeOf(waiting), restart: restartOf(waiting), deadline: waiting.startupDeadlineAt, attempt: waiting.attempt, creates: creates() },
      { state: 'STARTING', code: 'RUNNER_IMAGE_SKEW', restart: 'POD_RESTARTING', deadline: null, attempt: down.attempt, creates: made },
    );
    // The old binary: no gate at all. What part 1 alone leaves open.
    assert.equal(await w.primary.reconcile(down.id), 'WAITING');
    const old = await w.mappingOf(down.ownerId);
    assert.deepEqual([old.managementState, !!old.podUid, creates()], ['STARTING', true, made + 1], 'the NULL peer creates');
  });

  await t.test('(3) VOLUME_IN_USE to RUNNER_IMAGE_SKEW and back keeps the restart reason, with no deadline', async () => {
    const { w, profileB, b, creates, claimOf } = setup('held');
    // In STARTING with no Pod before anything holds the volume, as in managed-runner-recovery.pg.spec.ts (15).
    const down = await startingWithDeadline(w, b, 'held');
    const attachment = `csi-${claimOf(down).spec.volumeName}-maintenance-node`;
    const hold = () => w.cluster.volumeAttachments.set(attachment, {
      apiVersion: 'storage.k8s.io/v1', kind: 'VolumeAttachment', metadata: { name: attachment, uid: randomUUID() },
      spec: { attacher: 'rbd.csi.ceph.com', nodeName: 'maintenance-node', source: { persistentVolumeName: claimOf(down).spec.volumeName! } }, status: { attached: true },
    });
    const release = () => void w.cluster.volumeAttachments.delete(attachment);
    const state = async () => {
      const m = await w.mappingOf(down.ownerId);
      return { state: m.managementState, code: codeOf(m), restart: restartOf(m), deadline: m.startupDeadlineAt, attempt: m.attempt, podUid: m.podUid };
    };
    const made = creates();

    hold();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    assert.deepEqual(await state(), { state: 'STARTING', code: 'VOLUME_IN_USE', restart: 'POD_RESTARTING', deadline: null, attempt: down.attempt, podUid: null });

    const peer = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    release();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    assert.deepEqual(await state(), { state: 'STARTING', code: 'RUNNER_IMAGE_SKEW', restart: 'POD_RESTARTING', deadline: null, attempt: down.attempt, podUid: null }, 'volume free, the processes disagree');

    hold();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    assert.deepEqual(await state(), { state: 'STARTING', code: 'VOLUME_IN_USE', restart: 'POD_RESTARTING', deadline: null, attempt: down.attempt, podUid: null }, 'held again');

    release();
    await gone(peer);
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const at = w.now();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    const resumed = await w.mappingOf(down.ownerId);
    assert.deepEqual(
      [codeOf(resumed), resumed.startupDeadlineAt?.getTime(), resumed.attempt, !!resumed.podUid, creates()],
      ['POD_RESTARTING', at.getTime() + w.profile.lifecycle.startupDeadlineSeconds * 1000, down.attempt, true, made + 1],
      'both waits over: created, the restart reason back, a fresh deadline',
    );
  });

  await t.test('(4) an agreement read that throws creates nothing and writes nothing', async () => {
    const { w, creates } = setup('throws');
    let reads = 0;
    const failing = managerOf(w, w.profile, 'throws-process', {
      agreement: () => {
        reads += 1;
        return Promise.reject(new Error('the coordination database is not answering'));
      },
    });
    const ok = managerOf(w, w.profile, 'throws-ok');
    const starting = await startingWithDeadline(w, ok, 'throws');
    // The pass's own lease, taken and given back, touches `updated_at`; the gate writes nothing else.
    const stored = async () => {
      const { updatedAt: _touched, ...row } = await w.mappingOf(starting.ownerId);
      return row;
    };
    const before = await stored();
    const made = creates();
    await assert.rejects(failing.reconcile(starting.id), /the coordination database is not answering/);
    assert.equal(reads, 1, 'it read');
    assert.deepEqual(await stored(), before, 'nothing written');
    assert.equal(creates(), made, 'nothing created');
  });

  await t.test('(5) a skew that stands 10 minutes is logged as an error, and once more an hour later', async () => {
    const { w, b, logsB } = setup('standing');
    const starting = await startingWithDeadline(w, b, 'standing');
    await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    const errors = () => logsB.filter((line) => line.startsWith('error ') && line.includes('RUNNER_IMAGE_SKEW'));
    const pass = async (afterMs: number) => {
      w.advance(afterMs);
      assert.equal(await b.reconcile(starting.id), 'WAITING');
    };
    await pass(0);
    await pass(9 * 60_000);
    assert.equal(errors().length, 0, 'not before 10 minutes');
    await pass(60_000);
    assert.equal(errors().length, 1, 'at 10 minutes');
    await pass(30 * 60_000);
    await pass(29 * 60_000);
    assert.equal(errors().length, 1, 'not again within the hour');
    await pass(60_000);
    assert.equal(errors().length, 2, 'once more an hour later');
    assert.equal((await w.mappingOf(starting.ownerId)).revision, starting.revision + 1, 'only entering the wait bumped the revision');
  });

  await t.test('(6) a manager whose own leader has dropped its lock still holds while the peer lives', async () => {
    const { w, b, creates } = setup('own-gone');
    const down = await crashed(w, 'own-gone');
    await apiserver(w.profile.runner.image);
    const own = await apiserver(NEW_IMAGE);
    await gone(own);
    const made = creates();
    assert.equal(await b.reconcile(down.id), 'WAITING');
    const waiting = await w.mappingOf(down.ownerId);
    assert.deepEqual([waiting.managementState, codeOf(waiting), creates()], ['STARTING', 'RUNNER_IMAGE_SKEW', made]);
  });

  await t.test('(7) a READY runner of a previous image is not rolled while a peer disagrees, and is once the peer goes', async () => {
    const { w, profileB, b } = setup('no-roll');
    const { ownerId, mapping } = await w.readyRunner('no-roll');
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const processA = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    const before = await acted(w, ownerId);

    for (let pass = 0; pass < 3; pass += 1) assert.equal(await idlePass(w, b, mapping), 'READY', `pass ${pass}: idle, and left READY`);
    assert.deepEqual(await acted(w, ownerId), before, 'the row as it was: no reason, the same revision');

    await gone(processA);
    assert.equal(await idlePass(w, b, mapping), 'DRAINING', 'agreed: it rolls');
    assert.equal((await w.mappingOf(ownerId)).imageRollTo, NEW_IMAGE);
  });

  await t.test('(8) the old-pin manager does not roll back a Pod the new-pin manager made', async () => {
    const { w, profileB, a, b, imagesOf } = setup('no-rollback');
    const { ownerId, mapping } = await w.readyRunner('no-rollback');
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const processB = await apiserver(NEW_IMAGE);

    // The new-pin manager rolls the idle runner while it is the only process, and makes the next Pod.
    assert.equal(await idlePass(w, b, mapping), 'DRAINING');
    const draining = await w.mappingOf(ownerId);
    await managedRunnerHeartbeat(
      prisma,
      { mappingId: draining.id, generation: draining.generation, podUid: draining.podUid! },
      { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() },
      w.now(),
    );
    w.cluster.stopPod(managedPodName(draining.runnerId));
    const outcomes = await toReady(w, b, ownerId);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    const rolled = await w.mappingOf(ownerId);
    assert.ok(imagesOf(rolled).every((image) => image === NEW_IMAGE), 'made on the new pin');

    // The old process is seen again beside it: to its manager that Pod is of a previous image.
    await apiserver(w.profile.runner.image);
    const before = await acted(w, ownerId);
    const deletes = w.cluster.count('delete', 'pods');
    for (let pass = 0; pass < 3; pass += 1) assert.equal(await idlePass(w, a, rolled), 'READY', `pass ${pass}: not rolled back`);
    assert.deepEqual(await acted(w, ownerId), before);
    assert.equal(w.cluster.count('delete', 'pods'), deletes, 'its Pod is not deleted');
    assert.ok(imagesOf(rolled).every((image) => image === NEW_IMAGE));

    // Only once the new process is gone for good (a rollback) does the old pin take it back.
    await gone(processB);
    installManagedRunnerAdmission(w.cluster, prisma, w.profile);
    assert.equal(await idlePass(w, a, rolled), 'DRAINING');
  });

  await t.test('(9a) an Update Now pending during skew is not completed on an instance of this manager\'s pin', async () => {
    const { w, a } = setup('update-done');
    const { ownerId, mapping } = await w.readyRunner('update-done');
    await apiserver(w.profile.runner.image);
    const processB = await apiserver(NEW_IMAGE);
    await updateNow(w, mapping, false);
    const before = await acted(w, ownerId);
    assert.equal(await idlePass(w, a, mapping, BUSY), 'READY');
    assert.deepEqual(await acted(w, ownerId), before, 'not completed, nothing written');

    await gone(processB);
    assert.equal(await idlePass(w, a, mapping, BUSY), 'READY');
    assert.ok((await w.mappingOf(ownerId)).updateCompletedAt, 'agreed: the instance on the pin ends the request');
  });

  await t.test('(9b) an Update Now pending during skew does not roll an idle runner', async () => {
    const { w, profileB, b } = setup('update-idle');
    const { ownerId, mapping } = await w.readyRunner('update-idle');
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const processA = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    await updateNow(w, mapping, false);
    const before = await acted(w, ownerId);
    assert.equal(await idlePass(w, b, mapping), 'READY');
    assert.deepEqual(await acted(w, ownerId), before, 'neither completed nor rolled');

    await gone(processA);
    assert.equal(await idlePass(w, b, mapping), 'DRAINING', 'agreed: the update rolls it');
  });

  await t.test('(9c) an Update Now pending during skew does not stop a busy runner\'s Pod', async () => {
    const { w, profileB, b } = setup('update-busy');
    const { ownerId, mapping } = await w.readyRunner('update-busy');
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    const processA = await apiserver(w.profile.runner.image);
    await apiserver(NEW_IMAGE);
    await updateNow(w, mapping, true);
    const before = await acted(w, ownerId);
    const deletes = w.cluster.count('delete', 'pods');
    assert.equal(await idlePass(w, b, mapping, { activeTurns: 1 }), 'READY');
    assert.equal(w.cluster.count('delete', 'pods'), deletes, 'the Pod is not stopped');
    assert.deepEqual(await acted(w, ownerId), before, 'no stop recorded');

    await gone(processA);
    assert.equal(await idlePass(w, b, mapping, { activeTurns: 1 }), 'READY');
    assert.equal(w.cluster.count('delete', 'pods'), deletes + 1, 'agreed: the owner\'s stop is asked');
  });

  await t.test('(10) a manager whose own leader has dropped its lock rolls nothing while the peer lives', async () => {
    const { w, profileB, b } = setup('own-gone-roll');
    const { ownerId, mapping } = await w.readyRunner('own-gone-roll');
    installManagedRunnerAdmission(w.cluster, prisma, profileB);
    await apiserver(w.profile.runner.image);
    const own = await apiserver(NEW_IMAGE);
    await gone(own);
    const before = await acted(w, ownerId);
    assert.equal(await idlePass(w, b, mapping), 'READY');
    assert.deepEqual(await acted(w, ownerId), before);
  });

  await t.test('(11a) a standing skew met only by a READY runner of a previous image is logged as an error', async () => {
    await standingOnReady(await readyUnderSkew('standing-ready'));
  });

  await t.test('(11b) a standing skew met by a pending Update Now is logged as an error', async () => {
    const world = await readyUnderSkew('standing-update');
    await updateNow(world.w, world.mapping, false);
    await standingOnReady(world);
  });

  await t.test('(11c) an agreeing read resets the timer, so a new skew waits another 10 minutes', async () => {
    // Process A's manager, to which the Pod is current: only a pending Update Now reads the agreement, and an agreeing
    // read completes the request and leaves the runner READY.
    const { w, a, logsA } = setup('standing-reset');
    const { ownerId, mapping } = await w.readyRunner('standing-reset');
    await apiserver(w.profile.runner.image);
    const errors = () => logsA.filter((line) => line.startsWith('error ') && line.includes('managed runners: RUNNER_IMAGE_SKEW since'));
    const pass = async (afterMs: number) => {
      w.advance(afterMs - 1_000);
      assert.equal(await idlePass(w, a, mapping, BUSY), 'READY');
    };

    const peer = await apiserver(NEW_IMAGE);
    await updateNow(w, mapping, false);
    await pass(1_000);
    await pass(9 * 60_000);
    assert.equal((await w.mappingOf(ownerId)).updateCompletedAt, null, 'set up: the skew holds the request');

    await gone(peer);
    await pass(1_000);
    assert.ok((await w.mappingOf(ownerId)).updateCompletedAt, 'set up: an agreeing read');

    // A new skew, past 10 minutes after the first one began.
    await apiserver(NEW_IMAGE);
    w.advance(1_000); // asked after the last request completed, so it is pending
    await updateNow(w, mapping, false);
    await pass(60_000);
    const since = w.now().toISOString();
    await pass(9 * 60_000);
    assert.equal(errors().length, 0, 'not before 10 minutes of the new skew');
    await pass(60_000);
    assert.equal(errors().length, 1, 'at 10 minutes of the new skew');
    assert.ok(errors()[0].includes(`since ${since}`), errors()[0]);
  });

  await t.test('(12) the update-available columns do not flicker while the processes disagree, and settle once one is left', async () => {
    const { w, profileB, a } = setup('no-flicker');
    const profile = { ...profileB, runner: { ...profileB.runner, imageRevision: 'a800ca3973', imageVersion: '0.1.261-beta.83' } };
    const bNew = managerOf(w, profile, 'no-flicker-process-b2');
    const { ownerId, mapping } = await w.readyRunner('no-flicker');
    const columns = async () => {
      const m = await w.mappingOf(ownerId);
      return { sha: m.currentImageSha, version: m.currentImageVersion, since: m.imageOutdatedSince?.getTime() ?? null, revision: m.revision };
    };

    // Agreed, only the new process: its view is recorded (the Pod is of a previous image to it).
    const processB = await apiserver(NEW_IMAGE);
    await idlePass(w, bNew, mapping, BUSY);
    const recorded = await columns();
    assert.deepEqual([recorded.sha, recorded.version, recorded.since !== null], ['a800ca3973', '0.1.261-beta.83', true], 'recorded while agreed');

    // The old process joins: its own view (current) would clear the columns, the new one's would rewrite them.
    await apiserver(w.profile.runner.image);
    for (let pass = 0; pass < 4; pass += 1) {
      for (const manager of [a, bNew]) {
        w.advance(5_000);
        assert.equal(await idlePass(w, manager, mapping, BUSY), 'READY');
        assert.deepEqual(await columns(), recorded, `pass ${pass}: the columns as they were`);
      }
    }

    // The new process goes; the old one's view is current: cleared within one pass.
    await gone(processB);
    assert.equal(await idlePass(w, a, mapping, BUSY), 'READY');
    assert.deepEqual(await columns(), { sha: null, version: null, since: null, revision: recorded.revision }, 'settled to the remaining view');
  });
});
