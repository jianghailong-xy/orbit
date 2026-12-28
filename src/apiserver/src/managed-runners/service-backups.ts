import { randomBytes, randomUUID } from 'node:crypto';

import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type {
  ManagedService, ManagedServiceBackup, ManagedServiceBackupKind, ManagedServiceBackupSet, ManagedServiceRelease, ManagedServiceRestore,
  Prisma, PrismaClient,
} from '@prisma/client';

import { sandboxPodState, type KubeExec } from './kube-client';
import {
  buildServiceBackupPod, SERVICE_BACKUP_COMMAND, SERVICE_COPY_CONTAINER, serviceBackupPodName, serviceBackupPvcName,
} from './managed-service-pods';
import { quotaRefused } from './sandbox-queue';
import type { BackupObject, ServiceBackupBucket, SignedRequest } from './service-backup-bucket';
import { componentsOf } from './service-components';
import { keptFolders, storedFolders, targetRelease } from './service-folders';
import {
  asJson, BACKUP_EVERY_MS, BACKUP_LATE_MS, type Caller, codeOf, FRESH_START, NO_BACKUP_JOB, podReady, type ServiceLifecycle,
  TERMINAL_STATES, within,
} from './service-lifecycle';
import { openServiceSecret, sealServiceSecret, serviceSecretAad } from './service-secret-crypto';

/**
 * Copies of the folders an App keeps, outside the cluster, and their restore (docs/cloud-services-design.md §9.8).
 *
 * One job at a time works for a service: a copy, a restore, or the weekly restore test. It mounts a volume of its own,
 * never the one the app runs on, in a Pod that runs none of the app's code. That Pod encrypts and moves the bytes, and
 * asks here for a signed URL for each object, so it holds no key of the storage, and a restore cannot write there.
 *
 * A job is one pass through its method. When the apiserver that runs it ends, its lease runs out, and what it made is
 * removed: a copy is made again, and a restore starts again from its first step. The app's own volume is only read until
 * the one update that puts the restored volume in its place.
 */
export const SERVICE_BACKUPS = Symbol('SERVICE_BACKUPS');

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** A copy can be restored for this long. */
export const BACKUP_KEPT_MS = 7 * DAY;
/** A set takes copies for this long, so no copy that can be restored needs an object older than 14 days. */
const SET_OPEN_MS = 7 * DAY;
/** The bucket refuses to delete an object for 15 days. */
const SET_LOCKED_MS = 15 * DAY + HOUR;
/** The data of a stopped app does not change. It is still copied once a day, so that its copies stay new enough to be locked. */
const UNCHANGED_EVERY_MS = DAY;
const RETRY_MS = 5 * MINUTE;
const TEST_EVERY_MS = 7 * DAY;
const TEST_RETRY_MS = DAY;
const RESTORE_ATTEMPTS = 3;
const JOBS_AT_ONCE = 2;
const LEASE_MS = 2 * MINUTE;
const HEARTBEAT_MS = 30_000;
const STEP_TIMEOUT_MS = 5 * MINUTE;
const TRANSFER_TIMEOUT_MS = 2 * HOUR;
const OUTPUT_LINE_MAX = 4 * 1024 * 1024;

const log = new Logger('ServiceBackups');

/** Its message is for the app's owner. */
class BackupFailure extends Error {}
/** The job is no longer the service's: the app was deleted, stopped, or a restore was asked for. */
class JobEnded extends Error {}

interface Job {
  id: string;
  lease: string;
  restoreId: string | null;
}
type Work = { job: Job; run: () => Promise<void> };
type SetRow = Pick<ManagedServiceBackupSet, 'id' | 'serviceId' | 'ownerId' | 'passwordEnc'>;
type Copy = ManagedServiceBackup & { set: ManagedServiceBackupSet };
interface CopiedFolder { name: string; files: number; bytes: number; sha256?: string }
interface PodResult { snapshot?: string; addedBytes: number; folders: CopiedFolder[] }
interface PodJob {
  op: 'backup' | 'restore';
  roots?: string[];
  checksums?: boolean;
  snapshot?: string;
  folders?: string[];
  listed?: string[];
}

const copiedFolders = (json: Prisma.JsonValue): CopiedFolder[] => json as unknown as CopiedFolder[];
/** The root filesystem of every component of a release. */
const rootsOf = (release: ManagedServiceRelease): string[] => componentsOf(release, { requiredSecrets: [] }).map(({ rootDir }) => rootDir);
const copiedRoots = (copy: ManagedServiceBackup): string[] => (copy.rootDirs.length ? copy.rootDirs : [copy.rootDir]);
const after = (at: Date, ms: number): Date => new Date(at.getTime() + ms);

export class ServiceBackups {
  private readonly jobs = new Map<string, Promise<void>>();
  private readonly execs = new Set<KubeExec>();
  private closed = false;

  constructor(
    private readonly lifecycle: ServiceLifecycle,
    private readonly bucket: ServiceBackupBucket,
    private readonly pollMs = 2_000,
  ) {}

  private get db(): PrismaClient { return this.lifecycle.db; }
  private now(): Date { return this.lifecycle.now(); }

  /** Starts what is due. It does not wait for it: a copy can take minutes. */
  async sweep(): Promise<void> {
    if (this.closed) return;
    await this.purge();
    if (!this.lifecycle.enabled) return;
    await this.recover();
    await this.tellLate();
    const now = this.now();
    const due = await this.db.managedService.findMany({
      where: {
        deploymentId: this.lifecycle.deploymentId, deletedAt: null, backupLeaseId: null, backupPodClaim: null, backupClaims: { isEmpty: true },
        currentReleaseId: { not: null },
        OR: [{ restoreId: { not: null } }, { backupDueAt: null }, { backupDueAt: { lte: now } }, { restoreTestDueAt: { lte: now } }],
      },
      orderBy: [{ restoreId: { sort: 'asc', nulls: 'last' } }, { backupDueAt: { sort: 'asc', nulls: 'first' } }],
      select: { id: true },
    });
    for (const { id } of due) {
      if (this.jobs.size >= JOBS_AT_ONCE) return;
      if (this.jobs.has(id)) continue;
      const work = await this.take(id);
      if (!work) continue;
      this.jobs.set(id, this.perform(work).finally(() => this.jobs.delete(id)));
    }
  }

  async idle(): Promise<void> {
    await Promise.all(this.jobs.values());
  }

  /** Leaves the jobs to their leases: the next apiserver takes them up. */
  async close(): Promise<void> {
    this.closed = true;
    for (const exec of this.execs) exec.close();
    await this.idle();
  }

  // ---- What the owner asks for ----------------------------------------------------------------------------------

  async list(caller: Caller, id: string): Promise<ServiceBackupList> {
    await this.lifecycle.owned(caller, id);
    const [copies, restores] = await Promise.all([
      this.restorable(id),
      this.db.managedServiceRestore.findMany({ where: { serviceId: id }, orderBy: { startedAt: 'desc' }, take: 50 }),
    ]);
    return {
      backups: copies.map((copy) => ({
        id: copy.id, kind: copy.kind, dataAt: copy.dataAt.toISOString(), releaseId: copy.releaseId,
        folders: copiedFolders(copy.folders).map(({ name, files, bytes }) => ({ name, files, bytes })),
      })),
      restores: restores.map(restoreView),
    };
  }

  /** Closes the app and records the restore. The sweep does it. */
  async restore(caller: Caller, id: string, backupId: string, withoutUndo: boolean): Promise<ManagedService> {
    await this.lifecycle.requireEligible(this.db, caller.accountId);
    return this.lifecycle.serial(id, async () => {
      const row = await this.lifecycle.owned(caller, id);
      this.lifecycle.refuseWhileRestoring(row);
      if ((row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state) && !(await this.lifecycle.recovering(row))) || !settled(row)) {
        throw new ConflictException('The hosted service is already changing state.');
      }
      const copy = (await this.restorable(id)).find((one) => one.id === backupId);
      if (!copy) {
        throw new NotFoundException({ code: 'SERVICE_NO_SUCH_BACKUP', message: 'The app has no such copy, or it is older than 7 days.' });
      }
      try {
        setPassword(copy.set);
      } catch (error) {
        throw new ConflictException({ code: 'SERVICE_BACKUP_UNREADABLE', message: `${(error as Error).message} Nothing was changed.` });
      }
      await this.lifecycle.requireRoomToClone(row);
      const restoring = await this.db.$transaction(async (tx) => {
        const restore = await tx.managedServiceRestore.create({
          data: { serviceId: id, kind: 'RESTORE', backupId, withoutUndo, startedAt: this.now() },
        });
        return tx.managedService.update({ where: { id, state: row.state, stopReason: row.stopReason }, data: {
          ...FRESH_START, state: 'DEPLOYING', restoreId: restore.id, queuedFrom: null, queuedAt: null,
        } });
      });
      // A copy being made ends here: the app is down until the restore is done.
      await this.lifecycle.removePod(serviceBackupPodName(id), row);
      return restoring;
    });
  }

  /** The copies the owner can choose from, newest first. The newest is one whatever its age. */
  private async restorable(serviceId: string): Promise<Copy[]> {
    const copies = await this.db.managedServiceBackup.findMany({
      where: { serviceId, state: 'DONE', set: { passwordEnc: { not: null } } }, include: { set: true }, orderBy: { dataAt: 'desc' },
    });
    const oldest = after(this.now(), -BACKUP_KEPT_MS);
    return copies.filter((copy, i) => i === 0 || copy.dataAt >= oldest);
  }

  // ---- Jobs -----------------------------------------------------------------------------------------------------

  private take(id: string): Promise<Work | null> {
    return this.lifecycle.serial(id, async () => {
      const row = await this.db.managedService.findUnique({ where: { id } });
      if (!row || row.deletedAt || row.state === 'DELETED' || row.backupLeaseId || row.backupClaims.length || row.backupPodClaim) return null;
      const now = this.now();
      const job: Job = { id, lease: randomUUID(), restoreId: row.restoreId };
      const run = await this.choose(row, job, now);
      if (!run) return null;
      await this.db.managedService.update({ where: { id }, data: { backupLeaseId: job.lease, backupLeaseUntil: after(now, LEASE_MS) } });
      return { job, run };
    });
  }

  private async choose(row: ManagedService, job: Job, now: Date): Promise<Work['run'] | null> {
    if (row.restoreId) {
      const restore = await this.db.managedServiceRestore.update({ where: { id: row.restoreId }, data: { attempts: { increment: 1 } } });
      return () => this.restoreApp(job, restore);
    }
    if (!settled(row)) return null;
    const releases = await this.db.managedServiceRelease.findMany({ where: { serviceId: row.id } });
    if (!keptFolders(row, releases).length) {
      // Nothing to back up. A deploy that lists a folder makes a copy due.
      await this.db.managedService.update({ where: { id: row.id }, data: { backupDueAt: after(now, BACKUP_EVERY_MS), backupLateAt: null } });
      return null;
    }
    const testDue = !row.restoreTestDueAt || row.restoreTestDueAt <= now;
    if (row.restoreTestDueAt && testDue) {
      // The copy made for the test, before the next one is due: a large app's would otherwise always come first.
      const [newest] = await this.restorable(row.id);
      if (newest?.checksums && newest.dataAt >= row.restoreTestDueAt) return () => this.test(job, newest);
    }
    return !row.backupDueAt || row.backupDueAt <= now ? () => this.hourly(job, testDue) : null;
  }

  private async perform({ job, run }: Work): Promise<void> {
    const heartbeat = setInterval(() => {
      void this.db.managedService.updateMany({
        where: { id: job.id, backupLeaseId: job.lease }, data: { backupLeaseUntil: after(this.now(), LEASE_MS) },
      }).catch(() => undefined);
    }, HEARTBEAT_MS);
    heartbeat.unref();
    try {
      await run();
    } catch (error) {
      if (!(error instanceof JobEnded)) log.error(`A backup job of hosted service ${job.id} ended with an error. The next sweep goes on.`);
    } finally {
      clearInterval(heartbeat);
      if (!this.closed) await this.clean(job.id, job.lease).catch(() => log.warn(`The backup job of hosted service ${job.id} was not cleaned up yet.`));
    }
  }

  /** Under the service's lock, and only while the job is still the service's. */
  private held<T>(job: Job, work: (row: ManagedService) => Promise<T>): Promise<T> {
    return this.lifecycle.serial(job.id, async () => {
      const row = await this.db.managedService.findUnique({ where: { id: job.id } });
      if (
        this.closed || !row || row.deletedAt || row.state === 'DELETED' || row.backupLeaseId !== job.lease || row.restoreId !== job.restoreId
        // Being stopped, which ends the restore.
        || (job.restoreId && row.state !== 'DEPLOYING')
      ) {
        throw new JobEnded();
      }
      return work(row);
    });
  }

  private async until<T>(job: Job, late: string, look: (row: ManagedService) => Promise<T | null | false>): Promise<T> {
    const deadline = Date.now() + STEP_TIMEOUT_MS;
    for (;;) {
      const found = await this.held(job, look);
      if (found) return found;
      if (Date.now() >= deadline) throw new BackupFailure(late);
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }

  /** What jobs that ended without a word left behind, and volumes that could not be deleted yet. */
  private async recover(): Promise<void> {
    const left = await this.db.managedService.findMany({
      where: {
        deploymentId: this.lifecycle.deploymentId, deletedAt: null,
        OR: [
          { backupLeaseUntil: { lt: this.now() } },
          { backupLeaseId: null, OR: [{ backupPodClaim: { not: null } }, { backupClaims: { isEmpty: false } }] },
        ],
      },
      select: { id: true, backupLeaseId: true },
    });
    for (const { id, backupLeaseId } of left) {
      if (this.jobs.has(id)) continue;
      await this.clean(id, backupLeaseId).catch(() => log.warn(`The last backup job of hosted service ${id} was not cleaned up yet.`));
    }
  }

  private clean(id: string, lease: string | null): Promise<void> {
    return this.lifecycle.serial(id, async () => {
      const row = await this.db.managedService.findUnique({ where: { id } });
      if (!row || row.deletedAt || row.backupLeaseId !== lease) return;
      const now = this.now();
      const interrupted = { state: 'FAILED', endedAt: now, failure: 'It was interrupted.' } as const;
      const copies = await this.db.managedServiceBackup.updateMany({ where: { serviceId: id, state: 'RUNNING' }, data: interrupted });
      const tests = await this.db.managedServiceRestore.updateMany({ where: { serviceId: id, state: 'RUNNING', kind: 'TEST' }, data: interrupted });
      await this.db.managedService.update({ where: { id }, data: {
        backupLeaseId: null, backupLeaseUntil: null,
        ...(copies.count ? { backupDueAt: after(now, RETRY_MS) } : {}), ...(tests.count ? { restoreTestDueAt: after(now, HOUR) } : {}),
      } });
      if (!(await this.lifecycle.removePod(serviceBackupPodName(id), row))) return;
      const kept: string[] = [];
      for (const name of row.backupClaims) if (!(await this.lifecycle.removeClaim(row, name))) kept.push(name);
      await this.db.managedService.update({ where: { id }, data: { ...NO_BACKUP_JOB, backupClaims: kept } });
    });
  }

  // ---- A copy ---------------------------------------------------------------------------------------------------

  private async hourly(job: Job, checksums: boolean): Promise<void> {
    let backup: ManagedServiceBackup;
    try {
      backup = await this.copy(job, 'HOURLY', checksums);
    } catch (error) {
      if (!(error instanceof BackupFailure)) throw error;
      await this.held(job, (row) => this.db.managedService.update({ where: { id: row.id }, data: { backupDueAt: after(this.now(), RETRY_MS) } }));
      return;
    }
    const told = await this.held(job, async (row) => {
      const unchanged = TERMINAL_STATES.includes(row.state) && row.stoppedAt !== null && backup.dataAt >= row.stoppedAt;
      await this.db.managedService.update({ where: { id: row.id }, data: {
        backupDueAt: row.currentReleaseId === backup.releaseId ? after(backup.dataAt, unchanged ? UNCHANGED_EVERY_MS : BACKUP_EVERY_MS) : this.now(),
        backupLateAt: after(backup.dataAt, BACKUP_LATE_MS + (unchanged ? UNCHANGED_EVERY_MS : 0)),
        backupLateNoticeAt: null, restoreTestDueAt: row.restoreTestDueAt ?? backup.dataAt,
      } });
      return row.backupLateNoticeAt ? row : null;
    });
    if (told) {
      await this.lifecycle.notify(told.accountId, {
        serviceId: told.id, kind: 'BACKUPS_BACK', title: `${told.name} is backed up again`, message: 'A new copy of its data was made.',
      });
    }
  }

  /** One copy, of a clone of the volume; or, before a restore, of the volume itself, which nothing uses then. */
  private async copy(job: Job, kind: ManagedServiceBackupKind, checksums: boolean): Promise<ManagedServiceBackup> {
    const { set, release, backup } = await this.held(job, async (row) => {
      const set = await this.openSet(row);
      const release = await targetRelease(this.db, row);
      return { set, release, backup: await this.db.managedServiceBackup.create({ data: {
        setId: set.id, serviceId: row.id, kind, releaseId: release.id, rootDir: release.rootDir, rootDirs: rootsOf(release), dataAt: this.now(), startedAt: this.now(),
      } }) };
    });
    try {
      const claim = await this.held(job, (row) => this.lifecycle.claim(row));
      if (!claim) throw new BackupFailure('The app’s volume is missing.');
      await this.startPod(job, kind === 'HOURLY' ? await this.makeClaim(job, claim.metadata.name!) : claim.metadata.name!, false);
      const result = await this.run(set, { op: 'backup', roots: rootsOf(release), checksums });
      const now = this.now();
      const [done] = await this.db.$transaction([
        this.db.managedServiceBackup.update({ where: { id: backup.id, state: 'RUNNING' }, data: {
          state: 'DONE', endedAt: now, snapshot: result.snapshot, folders: result.folders as unknown as Prisma.InputJsonValue,
          checksums, addedBytes: result.addedBytes,
        } }),
        // This set has a good copy, so an older one is not needed for the next.
        this.db.managedServiceBackupSet.updateMany({
          where: { serviceId: job.id, id: { not: set.id }, closedAt: null }, data: { closedAt: now, purgeAt: after(now, SET_LOCKED_MS) },
        }),
      ]);
      return done;
    } catch (error) {
      const failure = error instanceof BackupFailure ? error.message : 'It was interrupted.';
      if (!this.closed) {
        await this.db.managedServiceBackup.updateMany({ where: { id: backup.id, state: 'RUNNING' }, data: { state: 'FAILED', endedAt: this.now(), failure } });
      }
      throw error;
    }
  }

  private async openSet(row: ManagedService): Promise<ManagedServiceBackupSet> {
    const newest = await this.db.managedServiceBackupSet.findFirst({ where: { serviceId: row.id, closedAt: null }, orderBy: { createdAt: 'desc' } });
    const now = this.now();
    if (newest && newest.createdAt > after(now, -SET_OPEN_MS)) return newest;
    const id = randomUUID();
    return this.db.managedServiceBackupSet.create({ data: {
      id, serviceId: row.id, ownerId: row.accountId, deploymentId: row.deploymentId, createdAt: now,
      passwordEnc: sealServiceSecret(randomBytes(32).toString('base64url'), serviceSecretAad(id, row.id, row.accountId)),
    } });
  }

  // ---- A restore ------------------------------------------------------------------------------------------------

  private async restoreApp(job: Job, restore: ManagedServiceRestore): Promise<void> {
    try {
      if (restore.attempts > RESTORE_ATTEMPTS) throw new BackupFailure('It was interrupted three times.');
      const { row, copy } = await this.replaceVolume(job, restore);
      await this.lifecycle.notify(row.accountId, {
        serviceId: row.id, kind: 'RESTORED', title: `${row.name} was restored`,
        message: `It has its data from ${copy.dataAt.toISOString().slice(0, 16).replace('T', ' ')} UTC again.`,
      });
    } catch (error) {
      if (error instanceof JobEnded || this.closed) return;
      const failure = error instanceof BackupFailure ? error.message : 'Orbit could not finish it.';
      if (!(error instanceof BackupFailure)) log.error(`Restore ${restore.id} of hosted service ${job.id} ended with an unexpected error.`);
      const row = await this.held(job, async (current) => {
        await this.db.$transaction([
          this.db.managedServiceRestore.update({ where: { id: restore.id }, data: { state: 'FAILED', endedAt: this.now(), failure } }),
          this.db.managedService.update({ where: { id: current.id }, data: { ...FRESH_START, state: 'DEPLOYING', restoreId: null } }),
        ]);
        return current;
      });
      job.restoreId = null;
      await this.lifecycle.notify(row.accountId, {
        serviceId: row.id, kind: 'RESTORE_FAILED', title: `${row.name} was not restored`, message: `${failure} The data it had was not changed.`,
      });
    }
  }

  private async replaceVolume(job: Job, restore: ManagedServiceRestore): Promise<{ row: ManagedService; copy: Copy }> {
    await this.until(job, 'The app did not stop in time.', (row) => this.lifecycle.halt(row));
    const copies = await this.restorable(job.id);
    const copy = copies.find(({ id }) => id === restore.backupId)
      ?? await this.db.managedServiceBackup.findUniqueOrThrow({ where: { id: restore.backupId }, include: { set: true } });
    const { row, old } = await this.held(job, async (row) => ({ row, old: await this.lifecycle.claim(row) }));
    // A volume that is gone, or that cannot be read, is not copied and not cloned: all of it comes from the copies.
    const empty = !old || restore.withoutUndo;
    if (!empty && !restore.undoBackupId) {
      const undo = await this.copy(job, 'BEFORE_RESTORE', false);
      await this.db.managedServiceRestore.update({ where: { id: restore.id }, data: { undoBackupId: undo.id } });
      await this.stopPod(job);
    }

    let release = await targetRelease(this.db, row);
    const whole = (copy: Copy) => rootsOf(release).every((root) => copiedRoots(copy).includes(root));
    const code = empty ? copies.find(whole) ?? copies[0] : null;
    // The version that ran is in no copy yet, so the newest version that is in one runs.
    const older = code !== null && !whole(code);
    if (older) release = await this.db.managedServiceRelease.findUniqueOrThrow({ where: { id: code.releaseId } });

    const claim = await this.makeClaim(job, empty ? null : row.pvcName);
    const folders = await this.fill(job, claim, copy, code, storedFolders(release.folders).map(({ name }) => name));
    await this.stopPod(job);
    await this.held(job, async (current) => {
      await this.db.$transaction([
        this.db.managedServiceRestore.update({ where: { id: restore.id }, data: {
          state: 'DONE', endedAt: this.now(), folders: folders as unknown as Prisma.InputJsonValue,
        } }),
        this.db.managedService.update({ where: { id: current.id }, data: {
          ...FRESH_START, state: 'DEPLOYING', restoreId: null, pvcName: claim, backupDueAt: this.now(),
          backupClaims: current.backupClaims.filter((name) => name !== claim),
          retiredPvcNames: [...current.retiredPvcNames, ...(old ? [current.pvcName] : [])],
          ...(empty ? { previousReleaseId: null } : {}),
          ...(older ? {
            ...codeOf(release), folders: asJson(storedFolders(release.folders)), targetReleaseId: release.id, currentReleaseId: release.id,
          } : {}),
        } }),
      ]);
    });
    job.restoreId = null;
    return { row, copy };
  }

  /** Brings a copy onto a volume, with the release in `code` when the volume is an empty one. */
  private async fill(job: Job, claim: string, copy: Copy, code: Copy | null, listed: string[]): Promise<CopiedFolder[]> {
    await this.startPod(job, claim, true);
    if (code) await this.run(code.set, { op: 'restore', snapshot: code.snapshot!, roots: copiedRoots(code) });
    const copied = copiedFolders(copy.folders);
    const { folders } = await this.run(copy.set, {
      op: 'restore', snapshot: copy.snapshot!, folders: copied.map(({ name }) => name), listed, checksums: copy.checksums,
    });
    for (const { name, files, bytes, sha256 } of copied) {
      const back = folders.find((folder) => folder.name === name);
      if (!back || back.files !== files || back.bytes !== bytes || (copy.checksums && (!sha256 || back.sha256 !== sha256))) {
        throw new BackupFailure(`The folder ${name} did not come back as it was copied.`);
      }
    }
    return folders;
  }

  /** Restores the newest copy, from the storage alone, onto a volume that is then deleted. */
  private async test(job: Job, copy: Copy): Promise<void> {
    const test = await this.db.managedServiceRestore.create({
      data: { serviceId: job.id, kind: 'TEST', backupId: copy.id, attempts: 1, startedAt: this.now() },
    });
    let failure: string | null = null;
    let folders: CopiedFolder[] = [];
    try {
      folders = await this.fill(job, await this.makeClaim(job, null), copy, copy, []);
    } catch (error) {
      if (!(error instanceof BackupFailure)) throw error;
      failure = error.message;
    }
    const row = await this.held(job, async (current) => {
      await this.db.$transaction([
        this.db.managedServiceRestore.update({ where: { id: test.id }, data: {
          state: failure ? 'FAILED' : 'DONE', endedAt: this.now(), failure, folders: folders as unknown as Prisma.InputJsonValue,
        } }),
        this.db.managedService.update({
          where: { id: current.id }, data: { restoreTestDueAt: after(this.now(), failure ? TEST_RETRY_MS : TEST_EVERY_MS) },
        }),
      ]);
      return current;
    });
    if (failure) {
      await this.lifecycle.notify(row.accountId, {
        serviceId: row.id, kind: 'RESTORE_TEST_FAILED', title: `A copy of ${row.name} could not be restored`,
        message: `Orbit tests a copy every week. ${failure} The app itself is not affected, and the test runs again tomorrow.`,
      });
    }
  }

  // ---- The Pod and its volume -----------------------------------------------------------------------------------

  /** A volume for this job: empty, or a clone. Its name is recorded first, so that it is deleted whatever happens. */
  private async makeClaim(job: Job, cloneOf: string | null): Promise<string> {
    const name = await this.held(job, async (row) => {
      const made = serviceBackupPvcName(row.id, row.backupClaimCount + 1);
      await this.db.managedService.update({
        where: { id: row.id }, data: { backupClaimCount: row.backupClaimCount + 1, backupClaims: [...row.backupClaims, made] },
      });
      try {
        await this.lifecycle.createObject(this.lifecycle.kube.persistentVolumeClaims, this.lifecycle.claimSpec(row, made, cloneOf ?? undefined), row);
      } catch (error) {
        if (quotaRefused(error)) throw new BackupFailure('There was no room for a second copy of the app’s disk.');
        throw error;
      }
      return made;
    });
    await this.until(job, 'The app’s disk could not be copied in time.', async (row) => (await this.lifecycle.claim(row, name))?.status?.phase === 'Bound');
    return name;
  }

  private async startPod(job: Job, claim: string, writes: boolean): Promise<void> {
    await this.held(job, async (row) => {
      // Admission reads what the Pod may mount from the row.
      await this.db.managedService.update({ where: { id: row.id }, data: { backupPodClaim: claim, backupPodWrites: writes } });
      const spec = buildServiceBackupPod(
        { id: row.id, deploymentId: row.deploymentId, backupPodClaim: claim, backupPodWrites: writes }, this.lifecycle.sandbox, this.lifecycle.kube.namespace,
      );
      try {
        await this.lifecycle.createObject(this.lifecycle.kube.pods, spec, row);
      } catch (error) {
        if (quotaRefused(error)) throw new BackupFailure('There was no room to start the backup.');
        throw error;
      }
    });
    await this.until(job, 'The backup did not start in time.', async () => {
      const pod = await this.lifecycle.kube.pods.get(serviceBackupPodName(job.id));
      if (['GONE', 'ENDED', 'TERMINATING'].includes(sandboxPodState(pod).state)) throw new BackupFailure('The backup’s machine was lost.');
      return podReady(pod);
    });
  }

  private async stopPod(job: Job): Promise<void> {
    await this.until(job, 'The backup did not end in time.', (row) => this.lifecycle.removePod(serviceBackupPodName(row.id), row));
    await this.held(job, (row) => this.db.managedService.update({ where: { id: row.id }, data: { backupPodClaim: null, backupPodWrites: false } }));
  }

  /** Gives the Pod one job, and answers its requests for signed URLs until it reports how the job ended. */
  private async run(set: SetRow, podJob: PodJob): Promise<PodResult> {
    const password = setPassword(set);
    let end: { result?: PodResult; failure?: string } | undefined;
    let text = '';
    let exec: KubeExec | undefined;
    let sending = Promise.resolve();
    const send = (value: unknown) => {
      const line = Buffer.from(`${JSON.stringify(value)}\n`);
      sending = sending.then(async () => {
        for (let i = 0; i < line.length; i += 64 * 1024) await exec!.write(line.subarray(i, i + 64 * 1024));
      });
      sending.catch(() => exec?.close());
    };
    try {
      exec = await this.lifecycle.kube.exec(serviceBackupPodName(set.serviceId), {
        command: [...SERVICE_BACKUP_COMMAND], container: SERVICE_COPY_CONTAINER, stdin: true,
        onStdout: (chunk) => {
          text += chunk.toString('utf8');
          const lines = text.split('\n');
          text = lines.pop()!;
          if (text.length > OUTPUT_LINE_MAX) exec?.close();
          for (const line of lines) {
            const message = parsed(line);
            if (!message || end) continue;
            if (message.result || message.failure) {
              end = message;
              void sending.then(() => exec?.closeStdin()).catch(() => undefined);
            } else void this.answer(set, podJob.op, message).then(send);
          }
        },
      });
      this.execs.add(exec);
      if (this.closed) exec.close();
      send({ ...podJob, password });
      await within(exec.done, TRANSFER_TIMEOUT_MS);
    } catch {
      if (!end) throw new BackupFailure('The connection to the backup was lost.');
    } finally {
      if (exec) {
        this.execs.delete(exec);
        exec.close();
      }
    }
    if (end?.result) return end.result;
    const why = (end?.failure ?? 'it ended without a result').replace(/[^\x20-\x7e]/g, '?').slice(0, 300);
    throw new BackupFailure(`The data could not be ${podJob.op === 'backup' ? 'copied' : 'brought back'}: ${why}.`);
  }

  /** One signed URL, for one object of this set. A restore gets none that writes, and nothing gets one that deletes. */
  private async answer(set: SetRow, op: PodJob['op'], request: PodRequest): Promise<PodAnswer> {
    const { id, type, name, size, sha256 } = request;
    try {
      const prefix = `apps/${set.id}/`;
      if (request.op === 'list' && /^(data|index|snapshots|keys)$/.test(type ?? '')) {
        const objects = await this.bucket.list(`${prefix}${type}/`);
        return { id, objects: objects.map((object) => ({ name: object.key.split('/').pop()!, size: object.size })) };
      }
      const key = objectKey(type, name);
      if (key && (request.op === 'get' || request.op === 'head')) {
        return { id, ...this.bucket.signGet(request.op === 'get' ? 'GET' : 'HEAD', prefix + key) };
      }
      if (key && request.op === 'put' && op === 'backup' && Number.isSafeInteger(size) && size! > 0 && /^[0-9a-f]{64}$/.test(sha256 ?? '')) {
        return { id, ...this.bucket.signPut(prefix + key, size!, sha256!) };
      }
      return { id, error: 'refused' };
    } catch {
      return { id, error: 'the storage did not answer the manager' };
    }
  }

  // ---- Alerts and retention -------------------------------------------------------------------------------------

  private async tellLate(): Promise<void> {
    const now = this.now();
    const running = { deploymentId: this.lifecycle.deploymentId, deletedAt: null, currentReleaseId: { not: null } } satisfies Prisma.ManagedServiceWhereInput;
    await this.db.managedService.updateMany({ where: { ...running, backupLateAt: null }, data: { backupLateAt: after(now, BACKUP_LATE_MS) } });
    const late = await this.db.managedService.findMany({ where: { ...running, backupLateAt: { lte: now }, backupLateNoticeAt: null, restoreId: null } });
    for (const row of late) {
      const releases = await this.db.managedServiceRelease.findMany({ where: { serviceId: row.id } });
      if (!keptFolders(row, releases).length) {
        await this.db.managedService.update({ where: { id: row.id }, data: { backupLateAt: null } });
        continue;
      }
      // Recorded before it is sent, so that one apiserver sends it, once.
      const { count } = await this.db.managedService.updateMany({ where: { id: row.id, backupLateNoticeAt: null }, data: { backupLateNoticeAt: now } });
      if (!count) continue;
      const { lastGood, lastFailure } = await lastBackups(this.db, row.id);
      const hours = lastGood && Math.floor((now.getTime() - lastGood.dataAt.getTime()) / HOUR);
      await this.lifecycle.notify(row.accountId, {
        serviceId: row.id, kind: 'BACKUPS_STOPPED', title: `${row.name} is not being backed up`,
        message: `${hours === null ? 'It has no good copy yet.' : `The last good copy is ${hours} hours old.`} ${lastFailure?.failure ?? ''} Orbit keeps trying.`.replace('  ', ' '),
      });
    }
  }

  /** Deletes one set whose time is over. Its row goes once the storage lists nothing of it. */
  private async purge(): Promise<void> {
    const now = this.now();
    const set = await this.db.managedServiceBackupSet.findFirst({
      where: { deploymentId: this.lifecycle.deploymentId, purgeAt: { lte: now } }, orderBy: { purgeAt: 'asc' },
    });
    if (!set) return;
    // Another apiserver, or a storage that does not answer, does not hold up the sweep.
    const { count } = await this.db.managedServiceBackupSet.updateMany({ where: { id: set.id, purgeAt: set.purgeAt }, data: { purgeAt: after(now, HOUR) } });
    if (!count) return;
    try {
      const objects: BackupObject[] = await this.bucket.list(`apps/${set.id}/`);
      let locked = false;
      for (let i = 0; i < objects.length && !locked; i += 8) {
        const removed = await Promise.all(objects.slice(i, i + 8).map(({ key }) => this.bucket.remove(key)));
        locked = removed.includes(false);
      }
      if (locked) await this.db.managedServiceBackupSet.update({ where: { id: set.id }, data: { purgeAt: after(now, DAY) } });
      else if (!objects.length || !(await this.bucket.list(`apps/${set.id}/`)).length) await this.db.managedServiceBackupSet.delete({ where: { id: set.id } });
    } catch {
      log.warn(`The backup set ${set.id} was not deleted from the storage yet.`);
    }
  }
}

/** The release that runs is the one that worked last, on the volume it belongs to: no deploy is under way. */
function settled(row: ManagedService): boolean {
  return row.snapshotPvcName === null && (row.targetReleaseId ?? row.currentReleaseId) === row.currentReleaseId;
}

/** What a set is encrypted with. Orbit's database has it, sealed with PROVIDER_SECRET_KEY, and nothing else does. */
function setPassword(set: SetRow): string {
  if (!set.passwordEnc) throw new BackupFailure('The copies of this app can no longer be read.');
  try {
    return openServiceSecret(set.passwordEnc, serviceSecretAad(set.id, set.serviceId, set.ownerId));
  } catch {
    throw new BackupFailure('This server cannot decrypt the copies: its PROVIDER_SECRET_KEY is not the one they were made with.');
  }
}

interface PodRequest { id: number; op?: string; type?: string; name?: string; size?: number; sha256?: string }
type PodAnswer = { id: number } & (SignedRequest | { objects: { name: string; size: number }[] } | { error: string });

function parsed(line: string): (PodRequest & { result?: PodResult; failure?: string }) | null {
  try {
    return JSON.parse(line) as PodRequest;
  } catch {
    return null;
  }
}

/** As restic lays out a repository in a bucket, so that an operator can read one with restic alone. */
function objectKey(type: string | undefined, name: string | undefined): string | null {
  if (type === 'config') return name ? null : 'config';
  if (!/^(data|index|snapshots|keys)$/.test(type ?? '') || !/^[0-9a-f]{64}$/.test(name ?? '')) return null;
  return type === 'data' ? `data/${name!.slice(0, 2)}/${name}` : `${type}/${name}`;
}

// ---- What the API shows ---------------------------------------------------------------------------------------------

export interface ServiceRestoreView {
  id: string;
  kind: 'RESTORE' | 'TEST';
  state: 'RUNNING' | 'DONE' | 'FAILED';
  backupId: string;
  /** The copy to restore to undo this. It can be, for 7 days. */
  undoBackupId: string | null;
  failure: string | null;
  startedAt: string;
  endedAt: string | null;
}

export interface ServiceBackupView {
  /** OFF: this server makes no backups. NOTHING_TO_BACK_UP: the app keeps no folder. WAITING: no copy yet. */
  state: 'OFF' | 'NOTHING_TO_BACK_UP' | 'WAITING' | 'OK' | 'LATE';
  /** The moment the newest good copy has the data of, and how long ago that is. */
  lastGoodAt: string | null;
  lastGoodAgeSeconds: number | null;
  /** The newest try, when it failed. */
  lastFailure: { at: string; reason: string } | null;
  restore: ServiceRestoreView | null;
  /** The newest weekly test, of a copy restored from the storage alone. */
  restoreTest: ServiceRestoreView | null;
}

export interface ServiceBackupList {
  backups: {
    id: string;
    kind: ManagedServiceBackupKind;
    dataAt: string;
    releaseId: string;
    folders: { name: string; files: number; bytes: number }[];
  }[];
  restores: ServiceRestoreView[];
}

const restoreView = (r: ManagedServiceRestore): ServiceRestoreView => ({
  id: r.id, kind: r.kind, state: r.state, backupId: r.backupId, undoBackupId: r.undoBackupId, failure: r.failure,
  startedAt: r.startedAt.toISOString(), endedAt: r.endedAt?.toISOString() ?? null,
});

async function lastBackups(db: Pick<PrismaClient, 'managedServiceBackup'>, serviceId: string) {
  const [lastGood, lastEnded] = await Promise.all([
    db.managedServiceBackup.findFirst({ where: { serviceId, state: 'DONE' }, orderBy: { dataAt: 'desc' } }),
    db.managedServiceBackup.findFirst({ where: { serviceId, state: { not: 'RUNNING' } }, orderBy: { startedAt: 'desc' } }),
  ]);
  return { lastGood, lastFailure: lastEnded?.state === 'FAILED' ? lastEnded : null };
}

export async function backupView(
  db: Pick<PrismaClient, 'managedServiceBackup' | 'managedServiceRestore'>, row: ManagedService, keepsFolders: boolean, on: boolean, now: Date,
): Promise<ServiceBackupView> {
  const last = (kind: 'RESTORE' | 'TEST') =>
    db.managedServiceRestore.findFirst({ where: { serviceId: row.id, kind }, orderBy: { startedAt: 'desc' } });
  const [{ lastGood, lastFailure }, restore, test] = await Promise.all([lastBackups(db, row.id), last('RESTORE'), last('TEST')]);
  return {
    state: !on ? 'OFF' : !keepsFolders ? 'NOTHING_TO_BACK_UP'
      : row.backupLateAt && row.backupLateAt <= now ? 'LATE' : lastGood ? 'OK' : 'WAITING',
    lastGoodAt: lastGood?.dataAt.toISOString() ?? null,
    lastGoodAgeSeconds: lastGood ? Math.max(0, Math.round((now.getTime() - lastGood.dataAt.getTime()) / 1000)) : null,
    lastFailure: lastFailure ? { at: (lastFailure.endedAt ?? lastFailure.startedAt).toISOString(), reason: lastFailure.failure ?? '' } : null,
    restore: restore && restoreView(restore), restoreTest: test && restoreView(test),
  };
}
