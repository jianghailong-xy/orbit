import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { PrismaService } from '../prisma/prisma.service';

/**
 * Drive usage's SQL, in one place so FilesService.driveUsage and DriveQuotaService.usageByOwner cannot drift
 * (docs/drive-usage-snapshot-change-plan.md §A.2, §A.3). Each sha256 counts once per account; a staging chunk counts
 * only when no version of the account names its content. Every lookup by content goes through the (owner_id, sha256)
 * indexes of 2090 and 2100: the old `NOT IN (SELECT sha256 FROM held)` scanned the whole CTE per attachment and did not
 * finish in 300 s for the largest account.
 *
 * The joins to drive_version and drive_entry are gone from the Drive share: drive_version_chunk_version_fkey and
 * drive_version_entry_fkey cascade, so every chunk has its version and entry.
 */

/** The Drive share per account: `owner_id`, `bytes`. One account when `ownerId` is given, else every account. */
export function driveShareSql(ownerId?: string): Prisma.Sql {
  const owner = ownerId ? Prisma.sql`AND c.owner_id = ${ownerId}::uuid` : Prisma.empty;
  const stagingOwner = ownerId ? Prisma.sql`AND sc.owner_id = ${ownerId}::uuid` : Prisma.empty;
  return Prisma.sql`
    SELECT held.owner_id::text AS owner_id, COALESCE(SUM(held.size), 0)::bigint AS bytes
      FROM (
        SELECT c.owner_id, c.sha256, MAX(c.size_bytes) AS size
          FROM drive_version_chunk c
         WHERE TRUE ${owner}
         GROUP BY c.owner_id, c.sha256
        UNION ALL
        SELECT sc.owner_id, sc.sha256, MAX(sc.size_bytes) AS size
          FROM drive_staging_chunk sc
         WHERE NOT EXISTS (SELECT 1 FROM drive_version_chunk c WHERE c.owner_id = sc.owner_id AND c.sha256 = sc.sha256)
               ${stagingOwner}
         GROUP BY sc.owner_id, sc.sha256
      ) AS held
     GROUP BY held.owner_id`;
}

/** What only Trash holds for one account, as `bytes`: a content with a version reference none of which is live. */
export function trashOnlySql(ownerId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT COALESCE(SUM(t.size), 0)::bigint AS bytes
      FROM (
        SELECT c.sha256, MAX(c.size_bytes) AS size
          FROM drive_version_chunk c
          JOIN drive_version v ON v.id = c.version_id
          JOIN drive_entry e ON e.id = v.entry_id
         WHERE c.owner_id = ${ownerId}::uuid
         GROUP BY c.sha256
        HAVING NOT BOOL_OR(v.trash_group_id IS NULL AND e.trashed_at IS NULL)
      ) AS t`;
}

/**
 * The attachments' share for one account, as `bytes`: each content once, none the Drive already counts. It reads the
 * unexpired rows' `sha256` and `size_bytes`, so it moves when an attachment is made or deleted (a session, turn or task
 * delete takes its rows by cascade), gets or loses its tombstone (`expired_at`) or gets its `sha256`, and when a Drive
 * write names or lets go of a content an attachment holds.
 */
export function otherSql(ownerId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT COALESCE(SUM(o.size), 0)::bigint AS bytes
      FROM (
        SELECT MAX(a.size_bytes) AS size
          FROM attachment a
         WHERE a.owner_id = ${ownerId}::uuid AND a.expired_at IS NULL
           AND (a.sha256 IS NULL
                OR (NOT EXISTS (SELECT 1 FROM drive_version_chunk c WHERE c.owner_id = a.owner_id AND c.sha256 = a.sha256)
                    AND NOT EXISTS (SELECT 1 FROM drive_staging_chunk sc WHERE sc.owner_id = a.owner_id AND sc.sha256 = a.sha256)))
         GROUP BY COALESCE(a.sha256, a.id::text)
      ) AS o`;
}

/**
 * One account's Drive share, what only its Trash holds and the attachments' share, as `drive`, `trash` and `other`, in
 * one statement so all three come from one snapshot: what DriveUsageWorker stores
 * (docs/drive-usage-snapshot-change-plan.md §B1.3), and the figures GET /drive/usage answers.
 */
export function usageFiguresSql(ownerId: string): Prisma.Sql {
  return Prisma.sql`
    SELECT COALESCE((SELECT bytes FROM (${driveShareSql(ownerId)}) AS d), 0)::bigint AS drive,
           (${trashOnlySql(ownerId)}) AS trash,
           (${otherSql(ownerId)}) AS other`;
}

const flagLog = new Logger('DriveUsage');

/**
 * After a Drive write or an attachment write committed: the account's stored usage may not count it yet (§B1.3, D1,
 * D6; every writer is in the census, drive-usage-writers.spec.ts). One autocommit
 * statement, never inside the writer's transaction. It creates the account's row when there is none (flagged, never
 * computed), and sets `stale` on one that is not already: a flag that waits on the worker's claim re-checks the row
 * after it and still sets it. An account already purged selects nothing, so no foreign key can fail.
 *
 * Never throws: the write has committed, and a lost flag is covered by the worker's 6-hour refresh.
 */
export async function flagDriveUsage(prisma: PrismaService, ownerIds: readonly string[]): Promise<void> {
  if (!ownerIds.length) return;
  try {
    await prisma.$executeRaw`
      INSERT INTO "drive_usage" ("owner_id", "stale")
      SELECT a."id", true FROM "account" a WHERE a."id" = ANY(${[...new Set(ownerIds)]}::uuid[])
      ON CONFLICT ("owner_id") DO UPDATE SET "stale" = true WHERE NOT "drive_usage"."stale"`;
  } catch (error) {
    flagLog.warn(`drive usage flag failed for ${ownerIds.join(', ')}: ${(error as Error)?.message ?? String(error)}`);
  }
}
