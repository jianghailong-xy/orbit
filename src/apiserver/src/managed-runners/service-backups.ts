import { randomBytes, randomUUID } from 'node:crypto';

import { BadRequestException, ConflictException, Logger, NotFoundException } from '@nestjs/common';
import type {
  ManagedService, ManagedServiceBackup, ManagedServiceBackupKind, ManagedServiceBackupSet, ManagedServiceDatabaseLog, ManagedServiceRelease, ManagedServiceRestore,
  Prisma, PrismaClient,
} from '@prisma/client';

import { sandboxPodState, type KubeExec } from './kube-client';
import {
  buildServiceBackupPod, SERVICE_BACKUP_COMMAND, SERVICE_COPY_CONTAINER, SERVICE_LOG_COLLECT_COMMAND, SERVICE_RUN_CONTAINER, serviceBackupPodName,
  serviceBackupPvcName, serviceRunPodName,
} from './managed-service-pods';
import { quotaRefused } from './sandbox-queue';
import type { BackupObject, ServiceBackupBucket, SignedRequest } from './service-backup-bucket';
import { componentsOf } from './service-components';
import {
  baseFor, completeUntil, databaseOf, lateSentence, LOG_EVERY_MS, type LogVisit, minute, moments, type RecoveredDatabase, SEGMENT,
  segmentKey, skips,
} from './service-database-log';
import { keptFolders, storedFolders, targetRelease } from './service-folders';
import {
  asJson, BACKUP_EVERY_MS, BACKUP_LATE_MS, type Caller, codeOf, FRESH_START, NO_BACKUP_JOB, podReady, type ServiceLifecycle,
  TERMINAL_STATES, within,
} from './service-lifecycle';
import { restoreEligible, serviceSettled } from './service-restore-eligibility';
import { restoreUndoOffer, type RestoreUndoOffer } from './service-restore-undo-offer';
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
 *
 * Beside the jobs, the log of a running app's database is collected every half minute, by the app's own Pod
 * (service-database-log.ts). It needs no lease: a segment is stored once, whoever sends it.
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
/** A copy with a database is tested once this much of the log has followed it, so that the test replays some. */
const TEST_LOG_MS = 10 * MINUTE;
const RESTORE_ATTEMPTS = 3;
const JOBS_AT_ONCE = 2;
const LEASE_MS = 2 * MINUTE;
const HEARTBEAT_MS = 30_000;
const STEP_TIMEOUT_MS = 5 * MINUTE;
const TRANSFER_TIMEOUT_MS = 2 * HOUR;
const OUTPUT_LINE_MAX = 4 * 1024 * 1024;
const LOGS_AT_ONCE = 8;
/** The Pod starts no new segment after a minute. */
const LOG_VISIT_TIMEOUT_MS = 3 * MINUTE;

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
interface PodTarget { pod: string; container: string; command: readonly string[] }
/** A database's log as a job needs it. */
interface OpenLog { row: ManagedServiceDatabaseLog; folder: string; password: string; set: SetRow }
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
  private readonly visits = new Map<string, Promise<void>>();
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
    await this.collectLogs();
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
    await Promise.all([...this.jobs.values(), ...this.visits.values()]);
  }

  /** Leaves the jobs to their leases: the next apiserver takes them up. */
  async close(): Promise<void> {
    this.closed = true;
    for (const exec of this.execs) exec.close();
    await this.idle();
  }

  // ---- What the owner asks for ----------------------------------------------------------------------------------

  async list(caller: Caller, id: string): Promise<ServiceBackupList> {
    const row = await this.lifecycle.owned(caller, id);
    const [copies, all, logs, restores, undoOffer] = await Promise.all([
      this.restorable(id),
      this.goodCopies(id),
      this.db.managedServiceDatabaseLog.findMany({ where: { serviceId: id } }),
      this.db.managedServiceRestore.findMany({ where: { serviceId: id }, orderBy: { startedAt: 'desc' }, take: 50 }),
      restoreUndoOffer(this.lifecycle, row),
    ]);
    return {
      moments: moments(all, logs, after(this.now(), -BACKUP_KEPT_MS)),
      backups: copies.map((copy) => ({
        id: copy.id, kind: copy.kind, dataAt: copy.dataAt.toISOString(), releaseId: copy.releaseId,
        folders: copiedFolders(copy.folders).map(({ name, files, bytes }) => ({ name, files, bytes })),
      })),
      restores: restores.map(restoreView),
      restoreUndoOffer: undoOffer,
    };
  }

  /** Closes the app and records the restore. The sweep does it. */
  async restore(caller: Caller, id: string, to: { backupId: string } | { at: Date }, withoutUndo: boolean): Promise<ManagedService> {
    await this.lifecycle.requireEligible(this.db, caller.accountId);
    return this.lifecycle.serial(id, async () => {
      const row = await this.lifecycle.owned(caller, id);
      this.lifecycle.refuseWhileRestoring(row);
      const recovering = await this.lifecycle.recovering(row);
      if (!restoreEligible(row, recovering)) {
        throw new ConflictException('The hosted service is already changing state.');
      }
      const copy = 'at' in to ? await this.copyBefore(row, to.at) : (await this.restorable(id)).find((one) => one.id === to.backupId);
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
        if (TERMINAL_STATES.includes(row.state)) await this.lifecycle.requireWithinPlan(tx, row);
        const restore = await tx.managedServiceRestore.create({
          data: { serviceId: id, kind: 'RESTORE', backupId: copy.id, targetAt: 'at' in to ? to.at : null, withoutUndo, startedAt: this.now() },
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
    const copies = await this.goodCopies(serviceId);
    const oldest = after(this.now(), -BACKUP_KEPT_MS);
    return copies.filter((copy, i) => i === 0 || copy.dataAt >= oldest);
  }

  private goodCopies(serviceId: string): Promise<Copy[]> {
    return this.db.managedServiceBackup.findMany({
      where: { serviceId, state: 'DONE', set: { passwordEnc: { not: null } } }, include: { set: true }, orderBy: { dataAt: 'desc' },
    });
  }

  /** The copy a moment is reached from. It may itself be older than 7 days: its set is there for as long as the next one's. */
  private async copyBefore(row: ManagedService, at: Date): Promise<Copy> {
    const now = this.now();
    if (at > now) throw new BadRequestException('That time has not come yet.');
    if (at < after(now, -BACKUP_KEPT_MS)) throw new NotFoundException({ code: 'SERVICE_NO_SUCH_BACKUP', message: 'That time is more than 7 days ago.' });
    const copies = await this.goodCopies(row.id);
    const base = baseFor(copies, await this.db.managedServiceDatabaseLog.findMany({ where: { serviceId: row.id } }), row.pvcName, at);
    if (!base) throw new NotFoundException({ code: 'SERVICE_NO_SUCH_BACKUP', message: 'The app has no copy from before that time.' });
    if ('gap' in base) throw new ConflictException({ code: 'SERVICE_MOMENT_NOT_KEPT', message: base.gap });
    return base.copy;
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
    if (!serviceSettled(row)) return null;
    const releases = await this.db.managedServiceRelease.findMany({ where: { serviceId: row.id } });
    if (!keptFolders(row, releases).length) {
      // Nothing to back up. A deploy that lists a folder makes a copy due.
      await this.db.managedService.update({ where: { id: row.id }, data: { backupDueAt: after(now, BACKUP_EVERY_MS), backupLateAt: null } });
      return null;
    }
    // The first copy of a volume with a database waits until the app runs, for only then its log begins.
    if (row.state !== 'RUNNING' && !TERMINAL_STATES.includes(row.state) && (await this.openLog(row).catch(() => null))?.row.completeUntil === null) return null;
    const testDue = !row.restoreTestDueAt || row.restoreTestDueAt <= now;
    if (row.restoreTestDueAt && testDue) {
      // The copy made for the test, before the next one is due: a large app's would otherwise always come first.
      const [newest] = await this.restorable(row.id);
      if (newest?.checksums && newest.dataAt >= row.restoreTestDueAt) {
        if (!newest.databaseLogId || row.state !== 'RUNNING' || after(newest.dataAt, TEST_LOG_MS) <= now) return () => this.test(job, newest);
        if (row.backupDueAt && row.backupDueAt > now) return null;
      }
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
        backupDueAt: row.currentReleaseId === backup.releaseId && !(await this.logBeganAfter(row, backup)) ? after(backup.dataAt, unchanged ? UNCHANGED_EVERY_MS : BACKUP_EVERY_MS) : this.now(),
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
    const log = await this.beginLog(job);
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
      const volume = kind === 'HOURLY' ? await this.makeClaim(job, claim.metadata.name!) : claim.metadata.name!;
      const dataUntil = this.now();
      await this.startPod(job, volume, false);
      const result = await this.run(set, { op: 'backup', roots: rootsOf(release), checksums });
      if (log && kind === 'BEFORE_RESTORE') await this.lastOfLog(job, log);
      const now = this.now();
      const [done] = await this.db.$transaction([
        this.db.managedServiceBackup.update({ where: { id: backup.id, state: 'RUNNING' }, data: {
          state: 'DONE', endedAt: now, snapshot: result.snapshot, folders: result.folders as unknown as Prisma.InputJsonValue,
          checksums, addedBytes: result.addedBytes, dataUntil, databaseLogId: log?.row.pvcName === claim.metadata.name ? log.row.id : null,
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
      const { row, copy, database } = await this.replaceVolume(job, restore);
      await this.lifecycle.notify(row.accountId, {
        serviceId: row.id, kind: 'RESTORED', title: `${row.name} was restored`,
        message: database
          ? `Its database is as it was at ${minute(restore.targetAt!)}${database.recoveredTo ? `, and its last change is from ${database.recoveredTo.slice(11, 19)}` : ''}. Its other files are from ${minute(copy.dataAt)}.`
          : `It has its data from ${minute(copy.dataAt)} again.`,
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

  private async replaceVolume(job: Job, restore: ManagedServiceRestore): Promise<{ row: ManagedService; copy: Copy; database: RecoveredDatabase | null }> {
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
    const database = restore.targetAt ? await this.bringForward(job, copy, release, restore.targetAt) : null;
    await this.stopPod(job);
    await this.held(job, async (current) => {
      await this.db.$transaction([
        this.db.managedServiceRestore.update({ where: { id: restore.id }, data: {
          state: 'DONE', endedAt: this.now(), folders: folders as unknown as Prisma.InputJsonValue, database: databaseJson(database),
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
    return { row, copy, database };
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

  /** Restores the newest copy, and its database to the end of its log, from the storage alone, onto a volume that is then deleted. */
  private async test(job: Job, copy: Copy): Promise<void> {
    const test = await this.db.managedServiceRestore.create({
      data: { serviceId: job.id, kind: 'TEST', backupId: copy.id, attempts: 1, startedAt: this.now() },
    });
    let failure: string | null = null;
    let folders: CopiedFolder[] = [];
    let database: RecoveredDatabase | null = null;
    try {
      folders = await this.fill(job, await this.makeClaim(job, null), copy, copy, []);
      database = await this.bringForward(job, copy, await this.db.managedServiceRelease.findUniqueOrThrow({ where: { id: copy.releaseId } }), null);
    } catch (error) {
      if (!(error instanceof BackupFailure)) throw error;
      failure = error.message;
    }
    const row = await this.held(job, async (current) => {
      await this.db.$transaction([
        this.db.managedServiceRestore.update({ where: { id: test.id }, data: {
          state: failure ? 'FAILED' : 'DONE', endedAt: this.now(), failure, folders: folders as unknown as Prisma.InputJsonValue,
          database: databaseJson(database),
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

  private async run(set: SetRow, podJob: PodJob): Promise<PodResult> {
    const target = { pod: serviceBackupPodName(set.serviceId), container: SERVICE_COPY_CONTAINER, command: SERVICE_BACKUP_COMMAND };
    const password = setPassword(set);
    const end = await this.talk<PodResult>(target, { ...podJob, password }, (request) => this.answer(set, podJob.op, request), TRANSFER_TIMEOUT_MS);
    if (end.result) return end.result;
    throw new BackupFailure(`The data could not be ${podJob.op === 'backup' ? 'copied' : 'brought back'}: ${end.failure}.`);
  }

  /** Gives a Pod one job, and answers its requests for signed URLs until it reports how the job ended. */
  private async talk<T>(
    { pod, container, command }: PodTarget, podJob: object, answer: (request: PodRequest) => Promise<PodAnswer>, timeoutMs: number,
    opened?: () => Promise<void>,
  ): Promise<{ result?: T; failure?: string }> {
    let end: { result?: T; failure?: string } | undefined;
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
      exec = await this.lifecycle.kube.exec(pod, {
        command: [...command], container, stdin: true,
        onStdout: (chunk) => {
          text += chunk.toString('utf8');
          const lines = text.split('\n');
          text = lines.pop()!;
          if (text.length > OUTPUT_LINE_MAX) exec?.close();
          for (const line of lines) {
            const message = parsed<T>(line);
            if (!message || end) continue;
            if (message.result || message.failure) {
              end = message;
              void sending.then(() => exec?.closeStdin()).catch(() => undefined);
            } else void answer(message).then(send);
          }
        },
      });
      this.execs.add(exec);
      if (this.closed) exec.close();
      await opened?.();
      send(podJob);
      await within(exec.done, timeoutMs);
    } catch (error) {
      if (error instanceof JobEnded) throw error;
      if (!end) throw new BackupFailure('The connection to the backup was lost.');
    } finally {
      if (exec) {
        this.execs.delete(exec);
        exec.close();
      }
    }
    if (end?.result) return { result: end.result };
    return { failure: (end?.failure ?? 'it ended without a result').replace(/[^\x20-\x7e]/g, '?').slice(0, 300) };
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

  // ---- The log of a database ------------------------------------------------------------------------------------

  /** Visits the databases that are due. It does not wait for them. */
  private async collectLogs(): Promise<void> {
    const now = this.now();
    const due = await this.db.managedService.findMany({
      where: { deploymentId: this.lifecycle.deploymentId, deletedAt: null, state: 'RUNNING', OR: [{ logDueAt: null }, { logDueAt: { lte: now } }] },
      orderBy: { logDueAt: { sort: 'asc', nulls: 'first' } }, select: { id: true, logDueAt: true },
    });
    for (const { id, logDueAt } of due) {
      if (this.visits.size >= LOGS_AT_ONCE) return;
      if (this.visits.has(id)) continue;
      // One apiserver makes this visit. One that ends without a word is made up for when it would have been over.
      const { count } = await this.db.managedService.updateMany({ where: { id, logDueAt }, data: { logDueAt: after(now, LOG_VISIT_TIMEOUT_MS) } });
      if (!count) continue;
      this.visits.set(id, this.collectLog(id)
        .catch(() => { if (!this.closed) log.error(`The database log of hosted service ${id} was not collected. The next sweep goes on.`); })
        .finally(() => this.visits.delete(id)));
    }
  }

  private async collectLog(id: string): Promise<void> {
    const open = await this.lifecycle.serial(id, async () => {
      const row = await this.db.managedService.findUnique({ where: { id } });
      if (!row || row.state !== 'RUNNING') return null;
      return this.openLog(row);
    });
    let failure: string | null = null;
    let visit: LogVisit | null = null;
    if (open) {
      try {
        visit = await this.visit(open, false);
        failure = visit.failure ? `They could not be copied: ${visit.failure}.` : null;
      } catch (error) {
        if (error instanceof JobEnded) return; // its volume was replaced
        if (!(error instanceof BackupFailure)) throw error;
        failure = error.message;
      }
    }
    if (this.closed) return;
    // An app without a database is looked at again when a version of it starts.
    await this.db.managedService.updateMany({ where: { id }, data: { logDueAt: after(this.now(), open ? LOG_EVERY_MS : HOUR) } });
    if (open) await this.tellLog(id, open.row.id, visit, failure);
  }

  /** The log of the volume the app works on, begun when there is none, and where its segments go now. Under the service's lock. */
  private async openLog(row: ManagedService): Promise<OpenLog | null> {
    const database = databaseOf(await targetRelease(this.db, row));
    if (!database) return null;
    let log = await this.db.managedServiceDatabaseLog.findUnique({ where: { serviceId_pvcName: { serviceId: row.id, pvcName: row.pvcName } } });
    if (!log) {
      const id = randomUUID();
      log = await this.db.managedServiceDatabaseLog.create({ data: {
        id, serviceId: row.id, pvcName: row.pvcName, createdAt: this.now(),
        keyEnc: sealServiceSecret(randomBytes(32).toString('base64url'), serviceSecretAad(id, row.id, row.accountId)),
      } });
    }
    return { row: log, folder: database.folder, password: logPassword(row, log), set: await this.openSet(row) };
  }

  /**
   * Has the Pod send the finished segments, and records how far the log is complete. `keep` leaves them on the volume,
   * which the backup Pod cannot write to.
   */
  private async visit({ row, folder, password, set }: OpenLog, keep: boolean): Promise<LogVisit> {
    const started = this.now();
    const target = keep
      ? { pod: serviceBackupPodName(row.serviceId), container: SERVICE_COPY_CONTAINER, command: SERVICE_BACKUP_COMMAND }
      : { pod: serviceRunPodName(row.serviceId), container: SERVICE_RUN_CONTAINER, command: SERVICE_LOG_COLLECT_COMMAND };
    let end: { result?: LogVisit; failure?: string };
    try {
      end = await this.talk<LogVisit>(target, { op: 'wal', password, folder, archive: row.id, keep }, async ({ id, op, type, name, size, sha256 }) => {
        if (type !== 'wal' || !SEGMENT.test(name ?? '')) return { id, error: 'refused' };
        const key = segmentKey(set.id, row.id, name!);
        if (op === 'head') return { id, ...this.bucket.signGet('HEAD', key) };
        if (op === 'put' && Number.isSafeInteger(size) && size! > 0 && /^[0-9a-f]{64}$/.test(sha256 ?? '')) return { id, ...this.bucket.signPut(key, size!, sha256!) };
        return { id, error: 'refused' };
      }, LOG_VISIT_TIMEOUT_MS, async () => {
        // The Pod has its volume for life. While the row still names this one, the Pod just reached is not a later one's.
        const now = await this.db.managedService.findUnique({ where: { id: row.serviceId }, select: { pvcName: true } });
        if (now?.pvcName !== row.pvcName) throw new JobEnded();
      });
      if (!end.result) throw new BackupFailure(`They could not be copied: ${end.failure}.`);
    } catch (error) {
      if (error instanceof BackupFailure && !this.closed) {
        await this.db.managedServiceDatabaseLog.updateMany({ where: { id: row.id }, data: { failure: error.message, failedAt: this.now() } });
      }
      throw error;
    }
    const visit = end.result;
    const until = completeUntil(started, visit);
    const failure = visit.failure ? `They could not be copied: ${visit.failure}.` : null;
    const shipped = visit.shipped.filter((name) => SEGMENT.test(name)).sort();
    let last = row.lastSegment;
    // What comes after a hole, or after the beginning, can be reached from a new copy alone.
    let copyDue = row.completeUntil === null || visit.began === true;
    for (const name of shipped) {
      copyDue ||= skips(last, name);
      if (last === null || name > last) last = name;
    }
    await this.db.managedServiceDatabaseLog.updateMany({ where: { id: row.id }, data: {
      lastSegment: last, failure, failedAt: failure ? this.now() : null,
      ...(!row.completeUntil || until > row.completeUntil ? { completeUntil: until } : {}),
    } });
    if (copyDue) {
      await this.db.managedService.updateMany({ where: { id: row.serviceId }, data: { backupDueAt: this.now() } });
    }
    return visit;
  }

  /** The log began while a copy was made that does not go with it. */
  private async logBeganAfter(row: ManagedService, backup: ManagedServiceBackup): Promise<boolean> {
    return backup.databaseLogId === null
      && await this.db.managedServiceDatabaseLog.count({ where: { serviceId: row.id, pvcName: row.pvcName, completeUntil: { not: null } } }) > 0
      && databaseOf(await targetRelease(this.db, row)) !== null;
  }

  /** Before a copy: its database can be brought forward only when no segment after it is thrown away. */
  private async beginLog(job: Job): Promise<OpenLog | null> {
    try {
      const { state, open } = await this.held(job, async (row) => ({ state: row.state, open: await this.openLog(row) }));
      if (!open || open.row.completeUntil) return open;
      if (state !== 'RUNNING') return null;
      await this.visit(open, false);
      return open;
    } catch (error) {
      if (error instanceof BackupFailure) return null; // the copy is still good for itself
      throw error;
    }
  }

  /** Sends what the app left when it was stopped for a restore, from the Pod that copies its volume. */
  private async lastOfLog(job: Job, open: OpenLog): Promise<void> {
    await this.held(job, async () => undefined);
    const { failure } = await this.visit(open, true);
    if (failure) throw new BackupFailure(`The last changes of the database could not be copied: ${failure}.`);
  }

  /** Brings the database of a copy that was just restored forward to a moment, or for a test to the end of its log. */
  private async bringForward(job: Job, copy: Copy, release: ManagedServiceRelease, target: Date | null): Promise<RecoveredDatabase | null> {
    if (!copy.databaseLogId) return null;
    const row = await this.held(job, async (current) => current);
    const log = await this.db.managedServiceDatabaseLog.findUnique({ where: { id: copy.databaseLogId } });
    if (!log) return null;
    const database = databaseOf(release);
    if (!database) throw new BackupFailure('The version of the app that runs now has no database. Restore a copy instead.');
    const sets = await this.db.managedServiceBackupSet.findMany({ where: { serviceId: row.id }, select: { id: true } });
    const setOf = new Map<string, string>();
    try {
      for (const { id } of sets) {
        for (const { key } of await this.bucket.list(segmentKey(id, log.id, ''))) setOf.set(key.split('/').pop()!, id);
      }
    } catch {
      throw new BackupFailure('The storage did not list the database’s log.');
    }
    const end = await this.talk<RecoveredDatabase>(
      { pod: serviceBackupPodName(row.id), container: SERVICE_COPY_CONTAINER, command: SERVICE_BACKUP_COMMAND },
      {
        op: 'recover', password: logPassword(row, log), folder: database.folder, archive: log.id, roots: [database.rootDir],
        segments: [...setOf.keys()].filter((name) => SEGMENT.test(name)).sort(), target: target?.toISOString(), check: target === null,
      },
      async ({ id, op, type, name }) => {
        const set = type === 'wal' && op === 'get' ? setOf.get(name ?? '') : undefined;
        return set ? { id, ...this.bucket.signGet('GET', segmentKey(set, log.id, name!)) } : { id, error: 'refused' };
      },
      TRANSFER_TIMEOUT_MS,
    );
    if (end.result) return end.result;
    throw new BackupFailure(`The database could not be brought back: ${end.failure}.`);
  }

  /** Tells the owner once when the log stays on the app's disk, and once when it is back in the storage. */
  private async tellLog(id: string, logId: string, visit: LogVisit | null, failure: string | null): Promise<void> {
    const row = await this.db.managedService.findUnique({ where: { id } });
    const log = await this.db.managedServiceDatabaseLog.findUnique({ where: { id: logId } });
    if (!row || !log || row.state !== 'RUNNING' || log.pvcName !== row.pvcName) return;
    const now = this.now();
    const late = lateSentence(log, row, visit, failure, now);
    if ((late !== null) === (row.logLateNoticeAt !== null) || (!late && failure)) return;
    // Recorded before it is sent, so that one apiserver sends it, once.
    const { count } = await this.db.managedService.updateMany({ where: { id, logLateNoticeAt: row.logLateNoticeAt }, data: { logLateNoticeAt: late ? now : null } });
    if (!count) return;
    await this.lifecycle.notify(row.accountId, late ? {
      serviceId: id, kind: 'DATABASE_LOG_STOPPED', title: `The database of ${row.name} is not being backed up`, message: `${late} Orbit keeps trying.`,
    } : {
      serviceId: id, kind: 'DATABASE_LOG_BACK', title: `The database of ${row.name} is backed up again`, message: 'Every change is copied within minutes again.',
    });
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

/** What a set is encrypted with. Orbit's database has it, sealed with PROVIDER_SECRET_KEY, and nothing else does. */
function setPassword(set: SetRow): string {
  if (!set.passwordEnc) throw new BackupFailure('The copies of this app can no longer be read.');
  try {
    return openServiceSecret(set.passwordEnc, serviceSecretAad(set.id, set.serviceId, set.ownerId));
  } catch {
    throw new BackupFailure('This server cannot decrypt the copies: its PROVIDER_SECRET_KEY is not the one they were made with.');
  }
}

/** What a database's log is encrypted with. */
function logPassword(row: Pick<ManagedService, 'id' | 'accountId'>, log: ManagedServiceDatabaseLog): string {
  try {
    return openServiceSecret(log.keyEnc, serviceSecretAad(log.id, row.id, row.accountId));
  } catch {
    throw new BackupFailure('This server cannot decrypt the database’s log: its PROVIDER_SECRET_KEY is not the one it was made with.');
  }
}

const databaseJson = (database: RecoveredDatabase | null): Prisma.InputJsonValue | undefined => (database ? { ...database } : undefined);

interface PodRequest { id: number; op?: string; type?: string; name?: string; size?: number; sha256?: string }
type PodAnswer = { id: number } & (SignedRequest | { objects: { name: string; size: number }[] } | { error: string });

function parsed<T>(line: string): (PodRequest & { result?: T; failure?: string }) | null {
  try {
    return JSON.parse(line) as PodRequest & { result?: T; failure?: string };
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
  /** The moment asked for, when it was not a copy. */
  targetAt: string | null;
  /** Where the database's log was used: the time of its last change, and how many segments were read. */
  database: RecoveredDatabase | null;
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
  /** The log of the app's database, or null when it has none. Every change up to `completeUntil` is outside the cluster. */
  database: {
    state: 'WAITING' | 'OK' | 'LATE';
    completeUntil: string | null;
    behindSeconds: number | null;
    lastFailure: { at: string; reason: string } | null;
  } | null;
  restore: ServiceRestoreView | null;
  /** The newest weekly test, of a copy restored from the storage alone. */
  restoreTest: ServiceRestoreView | null;
}

export interface ServiceBackupList {
  /** The stretches of time that the app's database can be brought back to any moment of, with `at`. Newest first. */
  moments: { from: string; to: string }[];
  backups: {
    id: string;
    kind: ManagedServiceBackupKind;
    dataAt: string;
    releaseId: string;
    folders: { name: string; files: number; bytes: number }[];
  }[];
  restores: ServiceRestoreView[];
  /** Whether a restore would copy the live disk first; computed when this list is read for the restore dialog. */
  restoreUndoOffer: RestoreUndoOffer;
}

const restoreView = (r: ManagedServiceRestore): ServiceRestoreView => ({
  id: r.id, kind: r.kind, state: r.state, backupId: r.backupId, targetAt: r.targetAt?.toISOString() ?? null,
  database: r.database as unknown as RecoveredDatabase | null, undoBackupId: r.undoBackupId, failure: r.failure,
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
  db: Pick<PrismaClient, 'managedServiceBackup' | 'managedServiceRestore' | 'managedServiceDatabaseLog'>, row: ManagedService, keepsFolders: boolean, on: boolean, now: Date,
): Promise<ServiceBackupView> {
  const last = (kind: 'RESTORE' | 'TEST') =>
    db.managedServiceRestore.findFirst({ where: { serviceId: row.id, kind }, orderBy: { startedAt: 'desc' } });
  const [{ lastGood, lastFailure }, restore, test, log] = await Promise.all([
    lastBackups(db, row.id), last('RESTORE'), last('TEST'),
    db.managedServiceDatabaseLog.findUnique({ where: { serviceId_pvcName: { serviceId: row.id, pvcName: row.pvcName } } }),
  ]);
  return {
    state: !on ? 'OFF' : !keepsFolders ? 'NOTHING_TO_BACK_UP'
      : row.backupLateAt && row.backupLateAt <= now ? 'LATE' : lastGood ? 'OK' : 'WAITING',
    lastGoodAt: lastGood?.dataAt.toISOString() ?? null,
    lastGoodAgeSeconds: lastGood ? Math.max(0, Math.round((now.getTime() - lastGood.dataAt.getTime()) / 1000)) : null,
    lastFailure: lastFailure ? { at: (lastFailure.endedAt ?? lastFailure.startedAt).toISOString(), reason: lastFailure.failure ?? '' } : null,
    database: log && {
      state: row.logLateNoticeAt ? 'LATE' : log.completeUntil ? 'OK' : 'WAITING',
      completeUntil: log.completeUntil?.toISOString() ?? null,
      behindSeconds: log.completeUntil ? Math.max(0, Math.round((now.getTime() - log.completeUntil.getTime()) / 1000)) : null,
      lastFailure: log.failure && log.failedAt ? { at: log.failedAt.toISOString(), reason: log.failure } : null,
    },
    restore: restore && restoreView(restore), restoreTest: test && restoreView(test),
  };
}
