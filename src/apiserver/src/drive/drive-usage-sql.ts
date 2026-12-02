import { Prisma } from '@prisma/client';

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

/** The attachments' share for one account, as `bytes`: each content once, none the Drive already counts. */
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
