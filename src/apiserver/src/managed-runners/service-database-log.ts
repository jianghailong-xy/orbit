import type { ManagedService, ManagedServiceBackup, ManagedServiceDatabaseLog, ManagedServiceRelease } from '@prisma/client';

import { componentsOf } from './service-components';
import { archivesLog } from './service-postgres';

/**
 * The log of an App's database, outside the cluster (docs/cloud-services-design.md §9.10). Postgres leaves each finished
 * segment on the volume; service-backups.ts has the App's own Pod send them on every half minute. A copy of the volume and
 * the segments after it bring the database back to any moment.
 *
 * A log belongs to one volume. Its objects lie in the set that is open when they are sent, so they are locked and deleted
 * with the copies of that time.
 */
const MINUTE = 60_000;
/** How often the finished segments are collected. */
export const LOG_EVERY_MS = 30_000;
/** Postgres finishes a segment within a minute of a change (archive_timeout), and may be a little late. */
const LOG_UNFINISHED_MS = 90_000;
/** The owner is told once the changes of this long are on the app's own disk alone: more than the 5 minutes promised. */
const LOG_LATE_MS = 5 * MINUTE;
/** Under this part of the disk free, a log that is not taken away is told at once. */
const LOW_SPACE = 0.25;
/** And under this one, a log that piles up because the storage fails: many writes can fill the rest between two visits. */
const HALF_SPACE = 0.5;
/** Segments that wait after a visit that sent others. */
const BACKLOG = 8;

/** What the Pod says after a visit (src/sandbox-init/service_wal.go). */
export interface LogVisit {
  shipped: string[];
  waiting: number;
  oldestAgeMs: number;
  freeBytes: number;
  totalBytes: number;
  /** No one collected the segments until now, so earlier ones may be gone. */
  began?: boolean;
  failure?: string;
}

export interface RecoveredDatabase { recoveredTo?: string; segments: number }

export const SEGMENT = /^[0-9A-F]{24}$/;
export const segmentKey = (setId: string, logId: string, name: string): string => `apps/${setId}/wal/${logId}/${name}`;

/** The component whose database hands over its log. Its folder is the preset's own. */
export function databaseOf(release: ManagedServiceRelease): { folder: string; rootDir: string } | null {
  const database = componentsOf(release, { requiredSecrets: [] }).find(({ preset, command }) => preset === 'postgres' && archivesLog(command));
  return database ? { folder: `${database.name}-data`, rootDir: database.rootDir } : null;
}

/** Every change up to here is in the storage, after a visit that began at `started`. */
export const completeUntil = (started: Date, visit: LogVisit): Date =>
  new Date(started.getTime() - (visit.waiting ? visit.oldestAgeMs : 0) - LOG_UNFINISHED_MS);

/** A segment between the last one that was sent and this one is not there. The first 8 digits are the timeline. */
export function skips(last: string | null, next: string): boolean {
  const place = (name: string) => BigInt(`0x${name.slice(8, 16)}`) * 256n + BigInt(`0x${name.slice(16)}`);
  return last !== null && place(next) > place(last) + 1n;
}

/** Why the owner has to know, or null while the log is where it should be. */
export function lateSentence(
  log: ManagedServiceDatabaseLog, row: Pick<ManagedService, 'runStartedAt'>, visit: LogVisit | null, failure: string | null, now: Date,
): string | null {
  const since = Math.max((log.completeUntil ?? log.createdAt).getTime(), row.runStartedAt?.getTime() ?? 0);
  const free = visit?.totalBytes ? visit.freeBytes / visit.totalBytes : 1;
  const waiting = visit?.waiting ?? 0;
  const filling = failure !== null && waiting > BACKLOG ? free < HALF_SPACE
    : free < LOW_SPACE && waiting > 0 && (failure !== null || waiting > BACKLOG);
  if (now.getTime() - since <= LOG_LATE_MS && !filling) return null;
  return `${log.completeUntil ? `The changes since ${minute(log.completeUntil)} are` : 'Its changes are'} only on the app’s own disk.`
    + `${failure ? ` ${failure}` : ''}`
    + `${visit?.totalBytes ? ` That disk is ${Math.round((1 - free) * 100)}% full, and the changes take more of it until they can be copied.` : ''}`;
}

export const minute = (at: Date): string => `${at.toISOString().slice(0, 16).replace('T', ' ')} UTC`;

type Base = Pick<ManagedServiceBackup, 'dataAt' | 'dataUntil' | 'databaseLogId'>;
/** The moment from which a copy can be brought forward. Recovery cannot stop inside the copy itself. */
export const copyUntil = ({ dataAt, dataUntil }: Base): Date => dataUntil ?? dataAt;

/**
 * The copy to begin from for a moment: the newest one from before it whose log reaches it, or for an app that has no log
 * then, the newest one. `gap` is what the owner is told when the moment lies
 * after the end of one volume's log and before the first copy of the next volume. `copies` are newest first.
 */
export function baseFor<T extends Base>(
  copies: T[], logs: ManagedServiceDatabaseLog[], pvcName: string, at: Date,
): { copy: T } | { gap: string } | null {
  const i = copies.findIndex((copy) => copyUntil(copy) <= at);
  if (i < 0) return null;
  const logFor = (copy: T) => logs.find(({ id }) => id === copy.databaseLogId);
  const reached = copies.slice(i).find((copy) => {
    const log = logFor(copy);
    return log && (log.pvcName === pvcName || (log.completeUntil && at <= log.completeUntil));
  });
  if (reached) return { copy: reached };
  const log = logFor(copies[i]);
  if (!log) return { copy: copies[i] };
  const to = log.completeUntil && log.completeUntil > copyUntil(copies[i]) ? log.completeUntil : copyUntil(copies[i]);
  return { gap: `The app’s disk was replaced at that time. Choose a time up to ${to.toISOString()}${i > 0 ? `, or from ${copyUntil(copies[i - 1]).toISOString()}` : ''}.` };
}

/** The stretches of time a database can be brought back to any moment of, newest first. */
export function moments(copies: Base[], logs: ManagedServiceDatabaseLog[], oldest: Date): { from: string; to: string }[] {
  return logs.flatMap((log) => {
    const froms = copies.filter(({ databaseLogId }) => databaseLogId === log.id).map((copy) => copyUntil(copy).getTime());
    const from = new Date(Math.max(Math.min(...froms), oldest.getTime()));
    return froms.length && log.completeUntil && log.completeUntil > from ? [{ from: from.toISOString(), to: log.completeUntil.toISOString() }] : [];
  }).sort((a, b) => (a.to < b.to ? 1 : -1));
}
