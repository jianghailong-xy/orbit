import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { PLAN_DRIVE_BYTES } from '@orbit/shared';
import type { AccountKind } from '@prisma/client';
import { noPlanReason, planEnded, planNotStarted, SEATED_MEMBER_WHERE, TEAM_DRIVE_BYTES_PER_SEAT, teamTerms } from '../accounts/allowances';
import { BILLED, type Billed, currentPeriod } from '../accounts/billing';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { FilesService } from '../files/files.service';
import { PrismaService } from '../prisma/prisma.service';
import { DriveUsageStore } from './drive-usage.service';

/** The code of a Drive write refused because the account's Drive is at its quota (`507`). The mount answers it ENOSPC. */
export const DRIVE_STORAGE_FULL = 'DRIVE_STORAGE_FULL';

/**
 * How long one account's Drive usage is used without reading it again (per apiserver), while a write fits under the limit.
 * A write that would not fit computes it again first, so a cached or stale figure can let a write past the limit, never
 * refuse one.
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
    private readonly store: DriveUsageStore,
  ) {}

  /** The instance default (ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES); null when this deployment sets none. */
  get defaultBytes(): number | null {
    return this.files.config.accountQuotaBytes ?? null;
  }

  /** The quota an account's row says, with the limit that applies; for TEAM, DEFAULT is 1 TiB × seats (§8.1), 0 while its plan has not started; for PERSONAL with billing on, 50 GiB on Free and 500 GiB on Pro. */
  quotaOf(
    account:
      | {
          kind?: AccountKind;
          seats?: number | null;
          billing?: Billed;
          seatedMembers?: number;
          driveQuotaBytes: bigint | null;
          driveQuotaUnlimited: boolean;
        }
      | null
      | undefined,
    at: Date = new Date(),
  ): DriveQuota {
    const pro = account?.kind !== 'TEAM' && billingEnabled() && currentPeriod(account?.billing, at)?.plan === 'PRO';
    const defaultBytes = account?.kind === 'TEAM'
      ? TEAM_DRIVE_BYTES_PER_SEAT * teamTerms({ seats: account.seats, billing: account.billing }, account.seatedMembers ?? 1, at).seats
      : billingEnabled()
        ? (pro ? PLAN_DRIVE_BYTES.PRO : PLAN_DRIVE_BYTES.FREE)
        : this.defaultBytes;
    if (account?.driveQuotaUnlimited) return { mode: 'UNLIMITED', customBytes: null, limitBytes: null, defaultBytes };
    if (account && account.driveQuotaBytes !== null) {
      const bytes = Number(account.driveQuotaBytes);
      return { mode: 'CUSTOM', customBytes: bytes, limitBytes: bytes, defaultBytes };
    }
    return { mode: 'DEFAULT', customBytes: null, limitBytes: defaultBytes, defaultBytes };
  }

  /** The limit that applies to `ownerId`'s Drive, null when there is none. */
  async limitOf(ownerId: string): Promise<number | null> {
    return (await this.readLimit(ownerId)).limit;
  }

  /** The limit, the enforced write ceiling (`enforcedLimit`), and why the team has no plan where that is what makes it 0. */
  private async readLimit(ownerId: string): Promise<{ limit: number | null; enforcedLimit: number | null; noPlan: string | null }> {
    const at = new Date();
    const account = await this.prisma.account.findUnique({
      where: { id: ownerId },
      select: {
        kind: true,
        seats: true,
        ...BILLED,
        driveQuotaBytes: true,
        driveQuotaUnlimited: true,
        _count: { select: { members: { where: SEATED_MEMBER_WHERE } } },
      },
    });
    const { limitBytes, mode } = this.quotaOf(account && { ...account, seatedMembers: account._count.members }, at);
    const noPlan = mode === 'DEFAULT' && account !== null && planNotStarted(account, at);
    // In record-only mode (`ORBIT_BILLING_LIMITS=record`), personal DEFAULT quotas unlock Pro's 500 GiB without
    // newly refusing Free writes beyond what `ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES` already enforces.
    const pro = account?.kind !== 'TEAM' && billingEnabled() && currentPeriod(account?.billing, at)?.plan === 'PRO';
    const enforcedLimit = mode === 'DEFAULT' && account?.kind !== 'TEAM' && billingEnabled() && !billingLimitsEnforced()
      ? (this.defaultBytes === null ? null : pro ? Math.max(this.defaultBytes, PLAN_DRIVE_BYTES.PRO) : this.defaultBytes)
      : limitBytes;
    return { limit: limitBytes, enforcedLimit, noPlan: noPlan ? noPlanReason(planEnded(account)) : null };
  }

  /**
   * What each account's Drive keeps, by account id, from the stored figure (DriveUsageStore): for every account, one
   * with no figure yet is not in the map; for one account, its figure is computed first when it has none.
   */
  async usageByOwner(ownerId?: string): Promise<Map<string, number>> {
    if (!ownerId) return this.store.all();
    return new Map([[ownerId, (await this.store.stored(ownerId)).driveBytes]]);
  }

  /**
   * What `ownerId`'s Drive keeps: the stored figure, read again when older here than USAGE_CACHE_MS, plus what was added
   * since it was read. `fresh` (a write would not fit) computes it now and stores it, whatever the stored figure says.
   */
  private async usedBytes(ownerId: string, fresh = false): Promise<number> {
    const cached = this.usageCache.get(ownerId);
    if (!fresh && cached && Date.now() - cached.at < USAGE_CACHE_MS) return cached.bytes;
    const { driveBytes: bytes } = fresh ? await this.store.recompute(ownerId) : await this.store.stored(ownerId);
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
   * Read without a lock and, while a write fits, from the stored figure and a cache: writes racing at the limit can pass
   * it by what they carry. A write that would not fit is decided on a figure computed now (design §5 step 3), so a stale
   * stored figure refuses nothing that fits, and the refusal names what the Drive keeps now.
   *
   * `openBytes` is what the account's open direct grants may still write (drive-direct.service.ts): bytes on their way
   * that no chunk row counts yet, which take room as kept bytes do.
   */
  async assertRoom(ownerId: string, addBytes: number, sha256?: string, openBytes = 0): Promise<void> {
    if (addBytes <= 0) return;
    const { enforcedLimit: limit, noPlan } = await this.readLimit(ownerId);
    if (limit === null) return;
    if ((await this.usedBytes(ownerId)) + openBytes + addBytes <= limit) return;
    const used = await this.usedBytes(ownerId, true);
    if (used + openBytes + addBytes <= limit) return;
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
        message: noPlan
          ? `This write of ${binarySize(addBytes)} was not kept: the team has no Drive space, because ${noPlan}.`
          : `Drive is full: ${binarySize(used)} of ${binarySize(limit)} is in use${openBytes > 0 ? `, and ${binarySize(openBytes)} more is being written` : ''}, `
          + `so this write of ${binarySize(addBytes)} was not kept. Empty Trash or delete files to make room, or ask your `
          + 'administrator for a larger quota.',
        usedBytes: used,
        quotaBytes: limit,
      },
      HttpStatus.INSUFFICIENT_STORAGE,
    );
  }
}
