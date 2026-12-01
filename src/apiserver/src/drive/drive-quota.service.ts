import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';

/** The code of a Drive write refused because the account's Drive is at its quota (`507`). The mount answers it ENOSPC. */
export const DRIVE_STORAGE_FULL = 'DRIVE_STORAGE_FULL';

/**
 * How long one account's Drive usage is used without reading it again (per apiserver), while a write fits under the limit.
 * A write that would not fit reads it again first, so a cached figure can let a write past the limit, never refuse one.
 */
const USAGE_CACHE_MS = 10_000;

/** What an account's quota is set to: the instance default, its own number of bytes, or no limit. */
export type DriveQuotaMode = 'DEFAULT' | 'CUSTOM' | 'UNLIMITED';

/** An account's quota as an administrator sees it: what is set, and the limit that applies (null: no limit). */
export interface DriveQuota {
  mode: DriveQuotaMode;
  /** Set exactly when `mode` is CUSTOM. */
  customBytes: number | null;
  limitBytes: number | null;
  /** The instance default (ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES), null when there is none: what DEFAULT would apply. */
  defaultBytes: number | null;
}

/** "52.1 GiB", "50 GiB", "1 TiB": binary units, as an administrator sets the quota, one decimal under 100, none above. */
export function binarySize(bytes: number): string {
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB', 'PiB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  if (unit === 0) return `${value} B`;
  const shown = value < 100 ? Math.round(value * 10) / 10 : Math.round(value);
  return `${shown} ${units[unit]}`;
}

/**
 * The account's Drive quota (docs/mocks/drive-account-quota, owner OK 2026-12-01: D1 B, D2 A). It counts what the drive
 * keeps — current files, older versions, Trash and writes not committed yet, each content once, as Files → Storage shows
 * the drive's share — and refuses only what would add bytes: a web upload past it as it opens, and any chunk, from the web
 * or a runner, that the account does not hold already. Attachments are never limited.
 */
@Injectable()
export class DriveQuotaService {
  private readonly usageCache = new Map<string, { bytes: number; at: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
  ) {}

  /** The instance default (ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES); null when this deployment sets none. */
  get defaultBytes(): number | null {
    return this.files.config.accountQuotaBytes ?? null;
  }

  /** The quota an account's row says, with the limit that applies. */
  quotaOf(user: { driveQuotaBytes: bigint | null; driveQuotaUnlimited: boolean }): DriveQuota {
    const defaultBytes = this.defaultBytes;
    if (user.driveQuotaUnlimited) return { mode: 'UNLIMITED', customBytes: null, limitBytes: null, defaultBytes };
    if (user.driveQuotaBytes !== null) {
      const bytes = Number(user.driveQuotaBytes);
      return { mode: 'CUSTOM', customBytes: bytes, limitBytes: bytes, defaultBytes };
    }
    return { mode: 'DEFAULT', customBytes: null, limitBytes: defaultBytes, defaultBytes };
  }

  /** The limit that applies to `ownerId`'s Drive, null when there is none. */
  async limitOf(ownerId: string): Promise<number | null> {
    const user = await this.prisma.user.findUnique({
      where: { id: ownerId },
      select: { driveQuotaBytes: true, driveQuotaUnlimited: true },
    });
    return user ? this.quotaOf(user).limitBytes : this.defaultBytes;
  }

  /** What each account's Drive keeps, by account id; an account with nothing in its Drive is not in the map. */
  async usageByOwner(ownerId?: string): Promise<Map<string, number>> {
    const owner = ownerId ? Prisma.sql`AND c.owner_id = ${ownerId}::uuid` : Prisma.empty;
    const stagingOwner = ownerId ? Prisma.sql`AND sc.owner_id = ${ownerId}::uuid` : Prisma.empty;
    // The drive's share as FilesService.driveUsage counts it: each sha256 once per account across its versions' chunks
    // (current or in Trash) and the chunks of its writes not committed yet.
    const rows = await this.prisma.$queryRaw<Array<{ owner_id: string; bytes: bigint }>>`
      WITH held AS (
        SELECT c.owner_id, c.sha256, MAX(c.size_bytes) AS size
          FROM drive_version_chunk c
          JOIN drive_version v ON v.id = c.version_id AND v.owner_id = c.owner_id
          JOIN drive_entry e ON e.id = v.entry_id AND e.owner_id = v.owner_id
         WHERE TRUE ${owner}
         GROUP BY c.owner_id, c.sha256
        UNION ALL
        SELECT sc.owner_id, sc.sha256, MAX(sc.size_bytes)
          FROM drive_staging_chunk sc
         WHERE NOT EXISTS (SELECT 1 FROM drive_version_chunk c WHERE c.owner_id = sc.owner_id AND c.sha256 = sc.sha256)
               ${stagingOwner}
         GROUP BY sc.owner_id, sc.sha256
      )
      SELECT owner_id::text AS owner_id, COALESCE(SUM(size), 0)::bigint AS bytes FROM held GROUP BY owner_id`;
    return new Map(rows.map((row) => [row.owner_id, Number(row.bytes)]));
  }

  /** What `ownerId`'s Drive keeps: read again when `fresh` or older than USAGE_CACHE_MS, else what was read plus what was added since. */
  private async usedBytes(ownerId: string, fresh = false): Promise<number> {
    const cached = this.usageCache.get(ownerId);
    if (!fresh && cached && Date.now() - cached.at < USAGE_CACHE_MS) return cached.bytes;
    const bytes = (await this.usageByOwner(ownerId)).get(ownerId) ?? 0;
    this.usageCache.set(ownerId, { bytes, at: Date.now() });
    return bytes;
  }

  /** A chunk of `bytes` was kept for `ownerId`: counted into the cached usage until it is read again. */
  noteAdded(ownerId: string, bytes: number): void {
    const cached = this.usageCache.get(ownerId);
    if (cached) cached.bytes += bytes;
  }

  /** Forget what was read of `ownerId`'s usage: after an administrator changes its quota, so the next write reads it fresh. */
  forget(ownerId: string): void {
    this.usageCache.delete(ownerId);
  }

  /**
   * Refuses, `507 DRIVE_STORAGE_FULL`, a write that would add `addBytes` to a Drive already at or past its limit. Nothing
   * is refused without a limit, a write that adds no bytes, or a chunk whose content (`sha256`) the account already holds.
   * Read without a lock and, while a write fits, from a cache: writes racing at the limit can pass it by what they carry.
   */
  async assertRoom(ownerId: string, addBytes: number, sha256?: string): Promise<void> {
    if (addBytes <= 0) return;
    const limit = await this.limitOf(ownerId);
    if (limit === null) return;
    if ((await this.usedBytes(ownerId)) + addBytes <= limit) return;
    const used = await this.usedBytes(ownerId, true);
    if (used + addBytes <= limit) return;
    if (sha256) {
      const [version, staging] = await Promise.all([
        this.prisma.driveVersionChunk.findFirst({ where: { ownerId, sha256 }, select: { sha256: true } }),
        this.prisma.driveStagingChunk.findFirst({ where: { ownerId, sha256 }, select: { sha256: true } }),
      ]);
      if (version ?? staging) return;
    }
    throw new HttpException(
      {
        code: DRIVE_STORAGE_FULL,
        message:
          `Drive is full: ${binarySize(used)} of ${binarySize(limit)} is in use, so this write of ${binarySize(addBytes)} `
          + 'was not kept. Empty Trash or delete files to make room, or ask your administrator for a larger quota.',
        usedBytes: used,
        quotaBytes: limit,
      },
      HttpStatus.INSUFFICIENT_STORAGE,
    );
  }
}
