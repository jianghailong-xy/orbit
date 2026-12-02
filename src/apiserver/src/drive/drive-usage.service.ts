import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { driveAndTrashSql, flagDriveUsage } from './drive-usage-sql';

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
 * two apiservers take one row in one round and nothing waits on a long transaction. Each account's Drive and Trash
 * bytes are then computed in one statement and settled. A write that commits during the computation flags the row
 * again, and the next round counts it. A computation or settle that fails flags the row again, so it is not left
 * looking current. Nothing reads the figure yet (stage B1): GET /drive/usage, the quota and Admin → Users stay live.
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
      const { drive, trash } = await this.compute(ownerId);
      await this.options.afterCompute?.(ownerId);
      if (await this.settle(ownerId, drive, trash, seen)) return true;
    } catch (error) {
      this.log.warn(`drive usage of ${ownerId} not computed: ${(error as Error)?.message ?? String(error)}`);
    }
    await flagDriveUsage(this.prisma, [ownerId]);
    return false;
  }

  /** It does not touch `stale`: a write that committed during the computation set it again, and the next round counts it. */
  private async settle(ownerId: string, driveBytes: bigint, trashBytes: bigint, seen: Date | null): Promise<boolean> {
    const settled = await this.prisma.$executeRaw`
      UPDATE "drive_usage" SET "drive_bytes" = ${driveBytes}, "trash_bytes" = ${trashBytes}, "computed_at" = now()
       WHERE "owner_id" = ${ownerId}::uuid AND "computed_at" IS NOT DISTINCT FROM ${seen}::timestamptz`;
    return settled === 1;
  }

  /** The account's Drive share and what only its Trash holds, from one snapshot. A read. */
  private async compute(ownerId: string): Promise<{ drive: bigint; trash: bigint }> {
    const [row] = await this.prisma.$queryRaw<Array<{ drive: bigint; trash: bigint }>>(driveAndTrashSql(ownerId));
    return row;
  }
}
