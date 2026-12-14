/**
 * The second pinned image (docs/runner-beta-updates-design.md §3): a deploy pins the newest stable release's image as
 * `runner.stableImage` beside `runner.image`, a beta, and an account without Beta updates has its Pods made from the
 * stable one, is rolled onto it when idle and is updated onto it; an account with Beta updates stays on `runner.image`.
 * The manager on KubernetesBackend against the in-memory namespace of `test-support/fake-kube-client.ts` with the
 * admission guard of the deployed profile installed, over a real PostgreSQL that `scripts/run-pg-spec.sh` migrates from
 * empty; the runner's side played by what its heartbeat route records; the clock is the test's.
 *
 *   bash scripts/run-pg-spec.sh src/apiserver/src/managed-runners/managed-runner-stable-image.pg.spec.ts
 *
 *   (1) new runners: a held account's Pod is made from runner.stableImage, a beta account's from runner.image, and a
 *       held account's crash restart is made from runner.stableImage again; the held one's status offers no update,
 *       and names the beta it does not take;
 *   (2) across a deploy: two runners on the image before it, an older beta; each status offers its own account's image,
 *       and once idle the held one rolls onto runner.stableImage and the beta one onto runner.image;
 *   (3) Update Now of a held account moves it onto runner.stableImage;
 *   (4) decision B1: a held account's runner already on a beta newer than the stable release is never moved back: not
 *       rolled, offered no Update Now, and its crash restart is made from runner.image again; once a deploy pins a
 *       stable release that overtakes the beta, its next idle roll moves it onto that one;
 *   (5) Beta updates turned on: the next idle roll moves the runner from runner.stableImage onto runner.image;
 *   (6) without runner.stableImage, as before: a held account's Pod is made from runner.image;
 *   (7) image agreement on both pins: a live process that pins the same runner.image with no stable image, or another
 *       one, holds a held account's create (RUNNER_IMAGE_SKEW); once it goes, the Pod is made from runner.stableImage.
 *
 * Not destructive: every row belongs to a user this run creates, and each world has a pool of its own;
 * `apiserver_process` is emptied before case (7), in the run's own database.
 */
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';

import { ConflictException } from '@nestjs/common';
import type { ManagedRunner, PrismaClient } from '@prisma/client';
import { Client } from 'pg';

import { prismaClientFor } from '../prisma/prisma-client';
import type { PrismaService } from '../prisma/prisma.service';
import { assertCoordinatorPgUrlIsIsolated, verifyCoordinatorPgIdentity } from '../projects/coordinator-pg-test-safety';
import { APISERVER_PROCESS_LOCK_PREFIX, ControlPlaneLeader } from '../realtime/control-plane-leader';
import { installManagedRunnerAdmission } from '../test-support/managed-runner-admission.fixture';
import { IDLE, managedRunnerWorld, quiet, type ManagedRunnerWorld } from '../test-support/managed-runner-world';
import { runnerImagePin } from './apiserver-runner-image';
import type { Pod } from './kube-client';
import { podImages } from './managed-runner-admission';
import { runnerImageAgreement } from './managed-runner-image-agreement';
import { ManagedRunnerManager, type ReconcileOutcome } from './managed-runner-manager';
import type { ManagedRunnerProfile } from './managed-runner-profile';
import { managedPodName } from './managed-runner-resources';
import { managedRunnerHeartbeat } from './managed-runner-sleep';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { ManagedRunnerWorker } from './managed-runner-worker';
import { ManagedRunnerService } from './managed-runner.service';

const URL = process.env.COORDINATOR_PG_URL;
const ON = { enabled: true, problem: null } as const;
/** The deploy's runner.image, a beta, and the newest stable release's image, each with its commit and release. */
const BETA = `registry.invalid/orbit-cloud-runner@sha256:${'b'.repeat(64)}`;
const BETA_SHA = 'b'.repeat(40);
const BETA_VERSION = '0.2.1-beta.1';
const STABLE = `registry.invalid/orbit-cloud-runner@sha256:${'c'.repeat(64)}`;
const STABLE_SHA = 'c'.repeat(40);
const STABLE_VERSION = '0.2.0';
/** What the image before the deploy (the world's runner.image) reports: a beta older than the stable release. */
const OLD_VERSION = '0.1.9-beta.4';
/** Another stable release's image, which some other process might pin. */
const OTHER_STABLE = `registry.invalid/orbit-cloud-runner@sha256:${'d'.repeat(64)}`;
/** A later stable release, newer than BETA: what a deploy after it pins. */
const NEXT_STABLE = { image: `registry.invalid/orbit-cloud-runner@sha256:${'e'.repeat(64)}`, revision: 'e'.repeat(40), version: '0.2.1' };
const SKEW_MESSAGE = 'A new version of Orbit is being deployed, so this runner starts once it is in place.';

const codeOf = (m: ManagedRunner) => (m.lastError as { code?: string } | null)?.code ?? null;

async function until(what: string, holds: () => boolean | Promise<boolean>, withinMs = 10_000): Promise<void> {
  const started = Date.now();
  while (!(await holds())) {
    assert.ok(Date.now() - started < withinMs, `${what}: not within ${withinMs} ms`);
    await sleep(25);
  }
}

test('an account without Beta updates has its Orbit Cloud runner made from runner.stableImage once one is pinned', {
  skip: !URL, concurrency: 1, timeout: 600_000,
}, async (t) => {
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

  /**
   * The deploy: the profile pins BETA as runner.image, the image before it as runner.previousImage and STABLE as
   * runner.stableImage, as deploy-stage.sh writes them, and the apiserver reads it as it starts again. The admission
   * guard answers by it, and a manager and the owner-facing service run on it, as the runtime builds them.
   */
  function deployed(w: ManagedRunnerWorld, opts: { stable?: false | { image: string; revision: string; version: string }; imageAgreement?: boolean } = {}) {
    const stable = opts.stable ?? { image: STABLE, revision: STABLE_SHA, version: STABLE_VERSION };
    const runner: ManagedRunnerProfile['runner'] = {
      ...w.profile.runner,
      image: BETA,
      imageRevision: BETA_SHA,
      imageVersion: BETA_VERSION,
      previousImage: w.profile.runner.image,
      ...(stable ? { stableImage: stable.image, stableImageRevision: stable.revision, stableImageVersion: stable.version } : {}),
    };
    const profile: ManagedRunnerProfile = { ...w.profile, runner };
    installManagedRunnerAdmission(w.cluster, prisma, profile);
    const manager = new ManagedRunnerManager(prisma, w.cluster.client(), profile, {
      holder: `deployed-${randomUUID().slice(0, 8)}`, now: w.now, random: () => 0.5, log: quiet, ownLocationOnly: true,
      ...(opts.imageAgreement ? { imageAgreement: () => runnerImageAgreement(prisma, runnerImagePin(profile.runner)) } : {}),
    });
    const runtime: ManagedRunnerRuntime = { available: true, profile, manager, worker: new ManagedRunnerWorker(manager, 60_000, quiet) };
    return { profile, manager, service: new ManagedRunnerService(prisma, ON, runtime) };
  }

  const imagesOf = (w: ManagedRunnerWorld, m: ManagedRunner): string[] => podImages(w.cluster.object<Pod>('pods', managedPodName(m.runnerId)));
  /** Beta updates, as Settings → General writes it; the world's own users have it on. */
  const betaUpdates = (ownerId: string, on: boolean) => db.user.update({ where: { id: ownerId }, data: { preferences: { acceptBetaUpdates: on } } });
  /** The release the runner reports, as its registration and heartbeat record it. */
  const reports = (m: ManagedRunner, version: string) => db.runner.update({ where: { id: m.runnerId }, data: { version } });

  /** Reconcile with `manager` until `until`, heartbeating a Pod that starts; the outcomes, in order. */
  async function driveWith(w: ManagedRunnerWorld, manager: ManagedRunnerManager, ownerId: string, until: ReconcileOutcome = 'READY'): Promise<ReconcileOutcome[]> {
    const outcomes: ReconcileOutcome[] = [];
    for (let i = 0; i < 40 && outcomes.at(-1) !== until && outcomes.at(-1) !== 'FAILED'; i += 1) {
      const mapping = await w.mappingOf(ownerId);
      outcomes.push(await manager.reconcile(mapping.id));
      const after = await w.mappingOf(ownerId);
      if (after.podUid && after.managementState === 'STARTING') {
        w.advance(1_000);
        await w.heartbeat(after.runnerId);
      }
      if (after.nextAttemptAt && after.nextAttemptAt > w.now()) w.clock.ms = after.nextAttemptAt.getTime() + 1;
    }
    return outcomes;
  }

  /** A new owner, with Beta updates on or off, whose runner `service` provisions and `manager` makes READY. */
  async function readyOn(w: ManagedRunnerWorld, d: ReturnType<typeof deployed>, label: string, beta: boolean) {
    const ownerId = await w.makeUser(label);
    await betaUpdates(ownerId, beta);
    await d.service.ensure(ownerId, `ensure-${label}`);
    const outcomes = await driveWith(w, d.manager, ownerId);
    assert.equal(outcomes.at(-1), 'READY', `${label}: ${outcomes.join(' → ')}`);
    return { ownerId, mapping: await w.mappingOf(ownerId) };
  }

  /** An idle report from the runner, then one pass. */
  async function idlePass(w: ManagedRunnerWorld, manager: ManagedRunnerManager, m: ManagedRunner, workload: Partial<typeof IDLE> = {}): Promise<ReconcileOutcome> {
    w.advance(1_000);
    await w.heartbeat(m.runnerId, workload);
    return manager.reconcile(m.id);
  }

  /** The instance accepts the roll's stop, the kubelet reports it exited, and the next generation is driven READY. */
  async function rollThrough(w: ManagedRunnerWorld, manager: ManagedRunnerManager, ownerId: string): Promise<ManagedRunner> {
    const draining = await w.mappingOf(ownerId);
    const answer = await managedRunnerHeartbeat(prisma, { mappingId: draining.id, generation: draining.generation, podUid: draining.podUid! },
      { ...IDLE, sleepReady: draining.stopRequestedAt!.toISOString() }, w.now());
    assert.deepEqual(answer.sleep, { requestedAt: draining.stopRequestedAt!.toISOString(), confirmed: true }, 'the idle instance accepts');
    w.cluster.stopPod(managedPodName(draining.runnerId));
    const outcomes = await driveWith(w, manager, ownerId);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    const rolled = await w.mappingOf(ownerId);
    assert.deepEqual({ generation: rolled.generation, rollTo: rolled.imageRollTo, pvcUid: rolled.pvcUid }, { generation: draining.generation + 1, rollTo: null, pvcUid: draining.pvcUid });
    return rolled;
  }

  /** A crash of the READY runner's Pod, driven back to READY: the restart makes the next generation. */
  async function crashAndRestart(w: ManagedRunnerWorld, manager: ManagedRunnerManager, m: ManagedRunner): Promise<ManagedRunner> {
    w.cluster.stopPod(managedPodName(m.runnerId), 1);
    const outcomes = await driveWith(w, manager, m.ownerId);
    assert.equal(outcomes.at(-1), 'READY', outcomes.join(' → '));
    const restarted = await w.mappingOf(m.ownerId);
    assert.equal(restarted.generation, m.generation + 1, 'the next generation');
    return restarted;
  }

  const refusedCurrent = (e: unknown) => e instanceof ConflictException && e.getStatus() === 409
    && (e.getResponse() as { code: string }).code === 'MANAGED_RUNNER_CURRENT';

  await t.test('(1) new runners: a held account\'s Pod is made from runner.stableImage, a beta account\'s from runner.image', async () => {
    const w = managedRunnerWorld(db);
    const d = deployed(w);
    const held = await readyOn(w, d, 'stable-new-held', false);
    const beta = await readyOn(w, d, 'stable-new-beta', true);
    assert.deepEqual(new Set(imagesOf(w, held.mapping)), new Set([STABLE]), 'the held account: every container on the stable image');
    assert.deepEqual(new Set(imagesOf(w, beta.mapping)), new Set([BETA]), 'the beta account: every container on runner.image');
    assert.equal(w.cluster.count('create', 'pods'), 2, 'one create each, both admitted by the guard');

    // Each on its own account's image: current, nothing rolled, nothing to update.
    await reports(held.mapping, STABLE_VERSION);
    await reports(beta.mapping, BETA_VERSION);
    for (const { mapping } of [held, beta]) {
      assert.equal(await idlePass(w, d.manager, mapping), 'READY');
      const after = await w.mappingOf(mapping.ownerId);
      assert.deepEqual({ rollTo: after.imageRollTo, outdated: after.imageOutdatedSince, sha: after.currentImageSha }, { rollTo: null, outdated: null, sha: null });
    }
    const heldStatus = await d.service.status(held.ownerId);
    assert.equal('update' in heldStatus, false, 'the held account is offered no update');
    assert.deepEqual(heldStatus.betaHeld, { latest: BETA_VERSION }, 'and is told of the beta it does not take');
    const betaStatus = await d.service.status(beta.ownerId);
    assert.deepEqual([betaStatus.update, betaStatus.betaHeld], [undefined, undefined], 'the beta account runs the newest image');
    await assert.rejects(d.service.updateNow(held.ownerId), refusedCurrent, 'Update Now is no way onto the beta');

    // A crash restart of the held account's runner is made from the stable image again.
    const restarted = await crashAndRestart(w, d.manager, held.mapping);
    assert.deepEqual(new Set(imagesOf(w, restarted)), new Set([STABLE]), 'the restart: the stable image');
  });

  await t.test('(2) across a deploy: once idle, the held runner rolls onto runner.stableImage and the beta one onto runner.image', async () => {
    const w = managedRunnerWorld(db);
    const before = w.profile.runner.image;
    const held = await w.readyRunner('stable-deploy-held');
    const beta = await w.readyRunner('stable-deploy-beta');
    await betaUpdates(held.ownerId, false);
    for (const { mapping } of [held, beta]) {
      await reports(mapping, OLD_VERSION);
      assert.deepEqual(new Set(imagesOf(w, mapping)), new Set([before]), 'before the deploy: both on the image it replaces');
    }
    const d = deployed(w);

    // Busy at the first pass after the deploy: nothing rolls, and each is found outdated against its own account's image.
    for (const { mapping } of [held, beta]) assert.equal(await idlePass(w, d.manager, mapping, { activeTurns: 1 }), 'READY');
    assert.deepEqual((await d.service.status(held.ownerId)).update,
      { running: { sha: '', version: OLD_VERSION }, current: { sha: STABLE_SHA, version: STABLE_VERSION }, phase: 'available' },
      'the held account is offered the stable release');
    assert.equal((await d.service.status(held.ownerId)).betaHeld, undefined, 'an update stands in place of the held card');
    assert.deepEqual((await d.service.status(beta.ownerId)).update,
      { running: { sha: '', version: OLD_VERSION }, current: { sha: BETA_SHA, version: BETA_VERSION }, phase: 'available' },
      'the beta account is offered the beta');

    // Idle: each rolls onto its own account's image.
    assert.equal(await idlePass(w, d.manager, held.mapping), 'DRAINING');
    assert.equal((await w.mappingOf(held.ownerId)).imageRollTo, STABLE, 'the held runner rolls onto the stable image');
    assert.equal(await idlePass(w, d.manager, beta.mapping), 'DRAINING');
    assert.equal((await w.mappingOf(beta.ownerId)).imageRollTo, BETA, 'the beta runner rolls onto runner.image');
    const heldAfter = await rollThrough(w, d.manager, held.ownerId);
    const betaAfter = await rollThrough(w, d.manager, beta.ownerId);
    assert.deepEqual(new Set(imagesOf(w, heldAfter)), new Set([STABLE]), 'after the deploy, the held runner on the stable image');
    assert.deepEqual(new Set(imagesOf(w, betaAfter)), new Set([BETA]), 'and the beta runner on the new beta');

    // On their images, idle: nothing more.
    await reports(heldAfter, STABLE_VERSION);
    await reports(betaAfter, BETA_VERSION);
    assert.equal(await idlePass(w, d.manager, heldAfter), 'READY');
    assert.equal(await idlePass(w, d.manager, betaAfter), 'READY');
    assert.equal((await d.service.status(held.ownerId)).update, undefined);
    assert.equal((await d.service.status(beta.ownerId)).update, undefined);
  });

  await t.test('(3) Update Now of a held account moves it onto runner.stableImage', async () => {
    const w = managedRunnerWorld(db);
    const held = await w.readyRunner('stable-update-now');
    await betaUpdates(held.ownerId, false);
    await reports(held.mapping, OLD_VERSION);
    const d = deployed(w);
    assert.equal(await idlePass(w, d.manager, held.mapping, { activeTurns: 1 }), 'READY', 'busy: found outdated, not rolled');

    w.advance(1_000);
    await w.heartbeat(held.mapping.runnerId);
    const answered = await d.service.updateNow(held.ownerId);
    assert.deepEqual(answered.update, { running: { sha: '', version: OLD_VERSION }, current: { sha: STABLE_SHA, version: STABLE_VERSION }, phase: 'updating' });
    assert.equal(await d.manager.reconcile(held.mapping.id), 'DRAINING');
    const draining = await w.mappingOf(held.ownerId);
    assert.deepEqual({ rollTo: draining.imageRollTo, asked: !!draining.updateRequestedAt }, { rollTo: STABLE, asked: true }, 'the owner\'s update rolls onto the stable image');
    const updated = await rollThrough(w, d.manager, held.ownerId);
    assert.deepEqual(new Set(imagesOf(w, updated)), new Set([STABLE]));
    assert.ok(updated.updateCompletedAt, 'the next generation READY ends the update');
  });

  await t.test('(4) decision B1: a held runner on a newer beta is never moved back, until a stable release overtakes the beta', async () => {
    const w = managedRunnerWorld(db);
    const d = deployed(w);
    // Made while its owner took betas: on runner.image, reporting that beta, newer than the stable release.
    const owner = await readyOn(w, d, 'stable-b1', true);
    assert.deepEqual(new Set(imagesOf(w, owner.mapping)), new Set([BETA]));
    await reports(owner.mapping, BETA_VERSION);
    await betaUpdates(owner.ownerId, false);

    for (const workload of [{ activeTurns: 1 }, {}]) {
      assert.equal(await idlePass(w, d.manager, owner.mapping, workload), 'READY', 'not rolled back, busy or idle');
    }
    const kept = await w.mappingOf(owner.ownerId);
    assert.deepEqual(
      { rollTo: kept.imageRollTo, outdated: kept.imageOutdatedSince, sha: kept.currentImageSha, version: kept.currentImageVersion, generation: kept.generation },
      { rollTo: null, outdated: null, sha: null, version: null, generation: owner.mapping.generation },
      'it counts as current: nothing outdated recorded, no roll',
    );
    const status = await d.service.status(owner.ownerId);
    assert.deepEqual([status.update, status.betaHeld], [undefined, undefined], 'no update to offer, and it runs the newest beta');
    await assert.rejects(d.service.updateNow(owner.ownerId), refusedCurrent, 'Update Now does not move it back');

    // Nor by its next Pod: a crash restart is made from runner.image again.
    const restarted = await crashAndRestart(w, d.manager, kept);
    assert.deepEqual(new Set(imagesOf(w, restarted)), new Set([BETA]), 'the restart: the beta it ran, not the older stable image');
    await reports(restarted, BETA_VERSION);
    assert.equal(await idlePass(w, d.manager, restarted), 'READY', 'and it stays');

    // A deploy pins a stable release newer than the beta: the next idle roll moves the runner onto it.
    const later = deployed(w, { stable: NEXT_STABLE });
    assert.equal(await idlePass(w, later.manager, restarted, { activeTurns: 1 }), 'READY', 'busy: found outdated');
    assert.deepEqual((await later.service.status(owner.ownerId)).update,
      { running: { sha: '', version: BETA_VERSION }, current: { sha: NEXT_STABLE.revision, version: NEXT_STABLE.version }, phase: 'available' },
      'offered the stable release that overtook its beta');
    assert.equal(await idlePass(w, later.manager, restarted), 'DRAINING');
    assert.equal((await w.mappingOf(owner.ownerId)).imageRollTo, NEXT_STABLE.image);
    const overtaken = await rollThrough(w, later.manager, owner.ownerId);
    assert.deepEqual(new Set(imagesOf(w, overtaken)), new Set([NEXT_STABLE.image]));

    // An older beta is moved: the stable release overtakes it (case 2), as does a runner reporting no release at all.
    const old = await readyOn(w, d, 'stable-b1-old', true);
    await reports(old.mapping, 'managed-abcdef1');
    await betaUpdates(old.ownerId, false);
    assert.equal(await idlePass(w, d.manager, old.mapping), 'DRAINING', 'a runner that reports no release is rolled');
    assert.equal((await w.mappingOf(old.ownerId)).imageRollTo, STABLE);
  });

  await t.test('(5) Beta updates turned on: the next idle roll moves the runner from runner.stableImage onto runner.image', async () => {
    const w = managedRunnerWorld(db);
    const d = deployed(w);
    const owner = await readyOn(w, d, 'stable-on', false);
    await reports(owner.mapping, STABLE_VERSION);
    assert.equal(await idlePass(w, d.manager, owner.mapping), 'READY', 'on the stable image, held: it stays');
    await betaUpdates(owner.ownerId, true);
    assert.equal(await idlePass(w, d.manager, owner.mapping, { activeTurns: 1 }), 'READY', 'busy: found outdated');
    assert.deepEqual((await d.service.status(owner.ownerId)).update?.current, { sha: BETA_SHA, version: BETA_VERSION }, 'offered the beta now');
    assert.equal(await idlePass(w, d.manager, owner.mapping), 'DRAINING');
    assert.equal((await w.mappingOf(owner.ownerId)).imageRollTo, BETA);
    const rolled = await rollThrough(w, d.manager, owner.ownerId);
    assert.deepEqual(new Set(imagesOf(w, rolled)), new Set([BETA]));
  });

  await t.test('(6) without runner.stableImage, as before: a held account\'s Pod is made from runner.image', async () => {
    const w = managedRunnerWorld(db);
    const d = deployed(w, { stable: false });
    assert.equal(d.manager.backend.stableImage, undefined);
    const held = await readyOn(w, d, 'unpinned-held', false);
    assert.deepEqual(new Set(imagesOf(w, held.mapping)), new Set([BETA]), 'no stable release: the beta, as decision A1 says');
  });

  await t.test('(7) image agreement compares both pins: a process with another stable pin, or none, holds a held account\'s create', async () => {
    await db.$executeRaw`DELETE FROM "apiserver_process"`;
    const holdsLock = async (id: string) => {
      const { rows: [row] } = await sql.query<{ held: boolean }>(
        `SELECT EXISTS (SELECT 1 FROM pg_locks l
                         WHERE l.locktype = 'advisory' AND l.granted AND l.objsubid = 1
                           AND ((l.classid::bigint << 32) | l.objid::bigint) = hashtextextended($1, 0)) AS "held"`,
        [APISERVER_PROCESS_LOCK_PREFIX + id],
      );
      return row.held;
    };
    /** A live apiserver process: its leader holds its lock, and its row says what it pins. */
    const apiserver = async (pin: string) => {
      const leader = new ControlPlaneLeader({ databaseUrl: url, processId: randomUUID(), pollMs: 100 });
      leaders.push(leader);
      await leader.tick();
      await until('the process holds its lock', () => holdsLock(leader.processId));
      await db.$executeRaw`
        INSERT INTO "apiserver_process" ("id", "started_at", "seen_at", "runner_image")
        VALUES (${leader.processId}::uuid, now(), now(), ${pin})`;
      return leader;
    };
    const gone = async (leader: ControlPlaneLeader) => {
      await leader.onModuleDestroy();
      await until('the lock is let go', async () => !(await holdsLock(leader.processId)));
    };

    const w = managedRunnerWorld(db);
    const d = deployed(w, { imageAgreement: true });
    const pin = runnerImagePin(d.profile.runner);
    assert.equal(pin, `${BETA} stable ${STABLE}`);
    await apiserver(pin);

    for (const [label, other] of [['no stable pin', BETA], ['another stable pin', runnerImagePin({ image: BETA, stableImage: OTHER_STABLE })]] as const) {
      const peer = await apiserver(other);
      const ownerId = await w.makeUser(`agreement-${label.replace(/ /g, '-')}`);
      await betaUpdates(ownerId, false);
      await d.service.ensure(ownerId, `ensure-${ownerId}`);
      const made = w.cluster.count('create', 'pods');
      // Provisioned up to the create, which waits.
      const outcomes: ReconcileOutcome[] = [];
      for (let i = 0; i < 40; i += 1) {
        const m = await w.mappingOf(ownerId);
        if (codeOf(m) === 'RUNNER_IMAGE_SKEW' || m.podUid || outcomes.at(-1) === 'FAILED') break;
        outcomes.push(await d.manager.reconcile(m.id));
        const after = await w.mappingOf(ownerId);
        if (after.nextAttemptAt && after.nextAttemptAt > w.now()) w.clock.ms = after.nextAttemptAt.getTime() + 1;
      }
      assert.equal(outcomes.at(-1), 'WAITING', outcomes.join(' → '));
      const waiting = await w.mappingOf(ownerId);
      assert.deepEqual(
        { state: waiting.managementState, code: codeOf(waiting), message: (waiting.lastError as { message?: string }).message, podUid: waiting.podUid, creates: w.cluster.count('create', 'pods') },
        { state: 'STARTING', code: 'RUNNER_IMAGE_SKEW', message: SKEW_MESSAGE, podUid: null, creates: made },
        `${label}: the create waits, and none is sent`,
      );
      assert.deepEqual((await runnerImageAgreement(prisma, pin)).others, [{ id: peer.processId, image: other }], `${label}: the peer and its pin`);

      await gone(peer);
      const outcomesAfter = await driveWith(w, d.manager, ownerId);
      assert.equal(outcomesAfter.at(-1), 'READY', outcomesAfter.join(' → '));
      assert.deepEqual(new Set(imagesOf(w, await w.mappingOf(ownerId))), new Set([STABLE]), `${label}: once it goes, made from the stable image`);
    }
  });
});
