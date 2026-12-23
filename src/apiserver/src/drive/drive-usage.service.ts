import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { flagDriveUsage, usageFiguresSql } from './drive-usage-sql';

/** How long the worker waits after one pass ends before the next starts (owner ruling Q1: a 15 s round is fine). */
export const DRIVE_USAGE_POLL_MS = 15_000;
/** How many accounts one claim takes. */
const CLAIM_BATCH = 20;

export interface DriveUsageWorkerOptions {
  pollMs?: number;
  /** False: no loop; a spec calls `pass` itself. */
  loop?: boolean;
  /** For specs: runs after an account's figures are computed and before they are settled; a throw is a failed computation. */
  afterCompute?: (ownerId: string) => Promise<void>;
}
export const DRIVE_USAGE_WORKER_OPTIONS = Symbol('DRIVE_USAGE_WORKER_OPTIONS');

/**
 * Keeps drive_usage current (docs/drive-usage-snapshot-change-plan.md §B1.3, §B1.4): one loop per apiserver, as
 * EmailOutboxWorker's is. Each pass claims what is due — flagged by a writer (`stale`), never computed, or computed
 * more than 6 hours ago — 20 rows at a time with SKIP LOCKED, clearing `stale` in the same autocommit statement, so no
 * two apiservers take one row in one round and nothing waits on a long transaction. Each account's Drive, Trash and
 * attachment bytes are then computed in one statement and settled. A write that commits during the computation flags the row
 * again, and the next round counts it. A computation or settle that fails flags the row again, so it is not left
 * looking current. DriveUsageStore, below, is what reads the figure.
 *
 * The settle is a compare-and-set on the `computed_at` the claim saw. A row never computed, or due by age, is still due
 * after a claim, so a second apiserver can claim it before the first settles; whichever settles second finds
 * `computed_at` moved and, its figure possibly older than the one settled, flags the row instead of overwriting it.
 */
@Injectable()
export class DriveUsageWorker implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('DriveUsage');
  private readonly options: DriveUsageWorkerOptions;
  private running = false;
  private stopping = false;
  private timer?: ReturnType<typeof setTimeout>;
  private inFlight?: Promise<unknown>;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(DRIVE_USAGE_WORKER_OPTIONS) options?: DriveUsageWorkerOptions,
  ) {
    this.options = options ?? {};
  }

  onModuleInit(): void {
    if (this.options.loop === false) return;
    this.running = true;
    this.tick();
  }

  async onModuleDestroy(): Promise<void> {
    this.running = false;
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    await this.inFlight;
  }

  private tick(): void {
    if (!this.running || this.inFlight) return;
    this.inFlight = this.pass()
      .catch((error) => this.log.error(`drive usage pass failed: ${(error as Error)?.message ?? String(error)}`))
      .finally(() => {
        this.inFlight = undefined;
        if (!this.running) return;
        this.timer = setTimeout(() => this.tick(), this.options.pollMs ?? DRIVE_USAGE_POLL_MS);
        this.timer.unref();
      });
  }

  /**
   * One pass: claim up to 20 due accounts, compute and settle each in turn, and claim again until a claim finds none.
   * An account is tried once per pass: one flagged again meanwhile, or whose computation failed, waits for the next.
   * A process stopping ends it between accounts, flagging what it had claimed and not settled. Answers how many it
   * settled.
   */
  async pass(): Promise<number> {
    let settled = 0;
    const tried: string[] = [];
    while (!this.stopping) {
      const claimed = await this.claim(tried);
      if (!claimed.length) break;
      tried.push(...claimed.map((row) => row.owner_id));
      for (const [index, row] of claimed.entries()) {
        if (this.stopping) {
          await flagDriveUsage(this.prisma, claimed.slice(index).map((left) => left.owner_id));
          break;
        }
        if (await this.refresh(row.owner_id, row.computed_at)) settled += 1;
      }
    }
    return settled;
  }

  /**
   * Due rows, `stale` cleared, in one autocommit statement: a row another apiserver's claim holds is skipped, and so is
   * one this pass has tried.
   */
  private async claim(tried: readonly string[]): Promise<Array<{ owner_id: string; computed_at: Date | null }>> {
    return this.prisma.$queryRaw<Array<{ owner_id: string; computed_at: Date | null }>>`
      WITH due AS (
        SELECT "owner_id" FROM "drive_usage"
         WHERE ("stale" OR "computed_at" IS NULL OR "computed_at" < now() - interval '6 hours')
           AND NOT ("owner_id" = ANY(${tried}::uuid[]))
         ORDER BY "stale" DESC, "computed_at" NULLS FIRST
         LIMIT ${CLAIM_BATCH}
         FOR UPDATE SKIP LOCKED
      )
      UPDATE "drive_usage" u SET "stale" = false
        FROM due WHERE u."owner_id" = due."owner_id"
      RETURNING u."owner_id"::text AS "owner_id", u."computed_at"`;
  }

  /** One account computed and settled; on any failure, or a settle another apiserver beat, the row is flagged again. */
  private async refresh(ownerId: string, seen: Date | null): Promise<boolean> {
    try {
      const figures = await this.compute(ownerId);
      await this.options.afterCompute?.(ownerId);
      if (await this.settle(ownerId, figures, seen)) return true;
    } catch (error) {
      this.log.warn(`drive usage of ${ownerId} not computed: ${(error as Error)?.message ?? String(error)}`);
    }
    await flagDriveUsage(this.prisma, [ownerId]);
    return false;
  }

  /** It does not touch `stale`: a write that committed during the computation set it again, and the next round counts it. */
  private async settle(ownerId: string, { drive, trash, other }: UsageFigures, seen: Date | null): Promise<boolean> {
    const settled = await this.prisma.$executeRaw`
      UPDATE "drive_usage"
         SET "drive_bytes" = ${drive}, "trash_bytes" = ${trash}, "other_bytes" = ${other}, "computed_at" = now()
       WHERE "owner_id" = ${ownerId}::uuid AND "computed_at" IS NOT DISTINCT FROM ${seen}::timestamptz`;
    return settled === 1;
  }

  /** The account's Drive share, what only its Trash holds and its attachments' share, from one snapshot. A read. */
  private async compute(ownerId: string): Promise<UsageFigures> {
    const [row] = await this.prisma.$queryRaw<UsageFigures[]>(usageFiguresSql(ownerId));
    return row;
  }
}

/** What `usageFiguresSql` answers. */
interface UsageFigures {
  drive: bigint;
  trash: bigint;
  other: bigint;
}

/**
 * An account's stored usage: what its Drive keeps, the part only Trash holds, what its attachments keep beyond the
 * Drive's, when that was computed, and whether a change may not be counted yet.
 */
export interface StoredDriveUsage {
  driveBytes: number;
  trashBytes: number;
  otherBytes: number;
  /** `computed_at`, ISO 8601. */
  asOf: string;
  stale: boolean;
}

/**
 * Reads drive_usage (docs/drive-usage-snapshot-change-plan.md §B2.1): what GET /drive/usage, the Drive quota, the
 * mount's `df` and Admin → Users show of an account's Drive and attachments, instead of computing it per request. The worker above keeps
 * the rows current; this computes one itself only for an account that has no figure yet, and for the quota before it
 * refuses a write (DriveQuotaService.assertRoom).
 */
@Injectable()
export class DriveUsageStore {
  constructor(private readonly prisma: PrismaService) {}

  /** The account's stored figure; one with no row, or a row never computed, is computed now and stored. */
  async stored(ownerId: string): Promise<StoredDriveUsage> {
    const [row] = await this.prisma.$queryRaw<
      Array<{ drive_bytes: bigint; trash_bytes: bigint; other_bytes: bigint; computed_at: Date | null; stale: boolean }>
    >`
      SELECT "drive_bytes", "trash_bytes", "other_bytes", "computed_at", "stale" FROM "drive_usage" WHERE "owner_id" = ${ownerId}::uuid`;
    if (!row?.computed_at) return this.recompute(ownerId);
    return {
      driveBytes: Number(row.drive_bytes),
      trashBytes: Number(row.trash_bytes),
      otherBytes: Number(row.other_bytes),
      asOf: row.computed_at.toISOString(),
      stale: row.stale,
    };
  }

  /**
   * The account's figure computed now, stored, and answered. The row is made first, so a write that commits during the
   * computation has one to flag; `stale` is never written here, so that flag stands and the worker counts the write.
   * The settle is the worker's compare-and-set on the `computed_at` read before computing: when the worker settled
   * meanwhile, its figure stays (this one may be from an older snapshot) and the answer is still what was computed here.
   */
  async recompute(ownerId: string): Promise<StoredDriveUsage> {
    await this.prisma.$executeRaw`
      INSERT INTO "drive_usage" ("owner_id") SELECT "id" FROM "account" WHERE "id" = ${ownerId}::uuid ON CONFLICT DO NOTHING`;
    const [before] = await this.prisma.$queryRaw<Array<{ computed_at: Date | null }>>`
      SELECT "computed_at" FROM "drive_usage" WHERE "owner_id" = ${ownerId}::uuid`;
    const { drive, trash, other } = await this.compute(ownerId);
    const [settled] = await this.prisma.$queryRaw<Array<{ computed_at: Date; stale: boolean }>>`
      UPDATE "drive_usage"
         SET "drive_bytes" = ${drive}, "trash_bytes" = ${trash}, "other_bytes" = ${other}, "computed_at" = now()
       WHERE "owner_id" = ${ownerId}::uuid AND "computed_at" IS NOT DISTINCT FROM ${before?.computed_at ?? null}::timestamptz
      RETURNING "computed_at", "stale"`;
    return {
      driveBytes: Number(drive),
      trashBytes: Number(trash),
      otherBytes: Number(other),
      asOf: (settled?.computed_at ?? new Date()).toISOString(),
      stale: settled?.stale ?? false,
    };
  }

  /** Every account's stored Drive bytes, by account id; an account with no figure yet is not in the map. */
  async all(): Promise<Map<string, number>> {
    const rows = await this.prisma.$queryRaw<Array<{ owner_id: string; drive_bytes: bigint }>>`
      SELECT "owner_id"::text AS "owner_id", "drive_bytes" FROM "drive_usage" WHERE "computed_at" IS NOT NULL`;
    return new Map(rows.map((row) => [row.owner_id, Number(row.drive_bytes)]));
  }

  /** The account's three figures, from one snapshot. A read; a spec holds a computation here. */
  protected async compute(ownerId: string): Promise<UsageFigures> {
    const [row] = await this.prisma.$queryRaw<UsageFigures[]>(usageFiguresSql(ownerId));
    return row;
  }
}
