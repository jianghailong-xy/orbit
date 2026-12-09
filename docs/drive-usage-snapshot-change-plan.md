# Drive usage, stored per account — change plan

Implements `docs/drive-usage-snapshot-design.md` (revised 2026-12-01). Paths are under `src/apiserver/` unless they start
with `src/`, `docs/`, `scripts/` or `.github/`. Line anchors are to the tree at `40db16baa9`.

Owner rulings this plan rests on: **Q1 settled** (a 15 s worker round is fine). **Q2 open**: stages A and B are both
planned, and Gate G1 between them is a decision the owner takes on measured numbers. Nothing in stage B is assumed.

| Stage | Design §7 step | What ships | Needs the owner |
| --- | --- | --- | --- |
| A | 1 | indexes, query rewrite, clients' failed-read state | board approval (web states); go for the production-copy restore |
| G1 | 2 | nothing: a measurement and a decision | the decision |
| B1 | 3 | `drive_usage` table, flags, census, worker, reads still live | — |
| G2 | — | stored figure compared with a live recompute on production | — (reported, not decided) |
| B2 | 4 | reads switch to the stored figure | — |
| B3 | 5 | clients' "Updating…" and "as of" | the board approved in stage A covers it |

## 0. Where this plan departs from the design

Each of these is a change to the approved design, stated here so none is silent. D1, D2 and D6 change behaviour and want
a yes from the design's owner before stage B starts; the rest correct citations or tighten a rule.

- **D1. The flag creates the row; it is not `UPDATE` only (design §4).** With `UPDATE` only, a change committed between a
  first reader's computation and its `INSERT` finds no row, flags nothing, and the row is then inserted current-looking
  and wrong until the 6-hour refresh. And an account with a quota of "no limit" that only writes through a mount never
  reads usage (`assertRoom` returns before reading it, drive/drive-quota.service.ts:135), so it would show "—" in
  Admin → Users for good. The flag becomes one `INSERT … ON CONFLICT DO UPDATE` (§B1.3). The design's reason for
  `UPDATE` only, a flag racing an account purge, is kept by inserting from a `SELECT` on `"user"`, so a purged account
  inserts nothing and no foreign key can fail. *If rejected:* keep `UPDATE` only, and make the first reader insert an
  uncomputed row **before** it computes (§B2.1 does that anyway).
- **D2. `computed_at` is nullable, `drive_bytes` and `trash_bytes` default 0.** NULL means "flagged, never computed", the
  state D1 creates. Readers treat it as no figure yet and compute once.
- **D3. Admin → Users needs no "—" (design §4, Reading).** With D1 every account that ever wrote has a row; one with no
  row has nothing in its Drive and reads 0, as today (`?? 0`, users/admin.controller.ts:114). No web change there.
- **D4. The census rule is wider than the design's.** The design pins writes to `drive_version_chunk`,
  `drive_staging_chunk`, `drive_version`, `drive_staging` and deletes of `drive_entry`. `trash_bytes` also moves when
  `drive_entry.trashed_at` is written (trash and restore), which that rule does not see. The census also pins every write
  of `trashed_at` / `trash_group_id` on `drive_entry` (§B1.4).
- **D5. Citations corrected.** (a) `1439_drive_entry_name_trgm` does **not** build concurrently; its own header says
  "Not CONCURRENTLY: Prisma runs a migration in a transaction" (prisma/migrations/1439_drive_entry_name_trgm/migration.sql:3).
  The pattern to follow is `1634_session_released_failed_idx` alone. (b) files/file-retention-sweep.ts:239 is the
  attachment tombstone `UPDATE`, not a staging delete; with `other_bytes` computed live it needs no flag. Only :182 gains
  `RETURNING owner_id`. (c) A fourth read of the Drive share exists that §7 step 4 does not list:
  `setDriveQuota` (users/admin.controller.ts:263).
- **D6. The flag carries `WHERE NOT stale`.** A folder upload flags once per chunk; without the guard each is a row
  rewrite. Under READ COMMITTED a flag that waits on the worker's claim re-checks the predicate on the claimed row and
  still sets it, so no flag is lost (pinned by spec T-B1.3).
- **D7. The Trash query is chosen by measurement.** Two spellings are written out (§A.3); G1 records both and stage A
  ships the faster. Their results are equal by construction and by spec.
- **D8. Android needs no stage A change.** Its Storage page already shows the failure with a retry
  (src/android/app/src/main/kotlin/io/orbitd/android/drive/DriveTrashStorage.kt:145, :150). Stage A checks it and adds a
  test; it adds no code there.

## Stage A — make the computation cheap (design §3, §7 step 1)

### A.1 Migrations

Numbers: the highest on this tree is `2010_run_event_text_trgm_small_pending_list`. Provisional numbers are **2020** and
**2030** (stage B1 takes **2040**). They must be re-checked right before landing against `origin/main`, every
`project/*` line and every pushed `orbit/*` branch
(`git ls-tree --name-only <ref> src/apiserver/prisma/migrations/`), and renumbered above all of them; say so in the
migration header as 1439 and 2000 do. Never renumber one that has landed.

`prisma/migrations/2020_drive_version_chunk_owner_sha256_idx/migration.sql`, built as 1634 is (only `SET`,
`DROP INDEX IF EXISTS`, `CREATE INDEX CONCURRENTLY`, `RESET`, so `prisma migrate deploy` sends it statement by
statement; prisma/migrations/1634_session_released_failed_idx/migration.sql:13-30):

```sql
SET lock_timeout = '2s';

DROP INDEX IF EXISTS "drive_version_chunk_owner_sha256_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "drive_version_chunk_owner_sha256_idx"
  ON "drive_version_chunk" ("owner_id", "sha256") INCLUDE ("size_bytes");

RESET statement_timeout;

RESET lock_timeout;
```

`prisma/migrations/2030_drive_staging_chunk_owner_sha256_idx/migration.sql`: the same six statements for
`"drive_staging_chunk_owner_sha256_idx" ON "drive_staging_chunk" ("owner_id", "sha256") INCLUDE ("size_bytes")`.

Each header states: what reads it (§A.3), that the build takes SHARE UPDATE EXCLUSIVE so reads and writes go on, and the
recovery for an interrupted build (the `DROP` removes the INVALID index on a re-run; then
`prisma migrate resolve --rolled-back <name>` and deploy again), as 1634's header does.

`prisma/schema.prisma`:

- `DriveStagingChunk` (after :3898): `@@index([ownerId, sha256], map: "drive_staging_chunk_owner_sha256_idx")`.
- `DriveVersionChunk` (after :3917): `@@index([ownerId, sha256], map: "drive_version_chunk_owner_sha256_idx")`.
- A `///` line on each saying `size_bytes` is the index's INCLUDE payload, in the migration only, as
  `task_project_rollup_covering_idx` does (schema.prisma:7193-7197).

`src/tasks/task-judgment-data-preserved.spec.ts`: add both migration names with their comment to the list that ends at
:3677 ("a later migration exists; re-read it…"); the spec fails on any migration it does not list.

### A.2 One source for the SQL

New file `src/drive/drive-usage-sql.ts`: fragments only (`Prisma.sql`), no provider, no write. Both
`FilesService.driveUsage` and `DriveQuotaService.usageByOwner` build their statements from it, so the two cannot drift
(design §3). It exports:

- `driveShareSql(owner?: string)`: the Drive share per account;
- `trashOnlySql(owner: string)`: what only Trash holds;
- `otherSql(owner: string)`: the attachments' share.

### A.3 The queries, in full

`$1` is the account. Every query keeps today's meaning: each `sha256` once per account, a staging chunk counted only when
no version of the account names its content, Trash as the content no live version names.

**Drive share**, one account or all (replaces the `held` CTE at drive/drive-quota.service.ts:89-103 and the first half of
files/files.service.ts:877-890). The joins to `drive_version` and `drive_entry` (drive-quota.service.ts:92-93,
files.service.ts:881-882) go: `drive_version_chunk_version_fkey` and `drive_version_entry_fkey` cascade
(schema.prisma:3914, :4010), so an inner join there filters nothing.

```sql
SELECT held.owner_id::text AS owner_id, COALESCE(SUM(held.size), 0)::bigint AS bytes
  FROM (
    SELECT c.owner_id, c.sha256, MAX(c.size_bytes) AS size
      FROM drive_version_chunk c
     WHERE TRUE /* AND c.owner_id = $1::uuid */
     GROUP BY c.owner_id, c.sha256
    UNION ALL
    SELECT sc.owner_id, sc.sha256, MAX(sc.size_bytes) AS size
      FROM drive_staging_chunk sc
     WHERE NOT EXISTS (SELECT 1 FROM drive_version_chunk c
                        WHERE c.owner_id = sc.owner_id AND c.sha256 = sc.sha256)
           /* AND sc.owner_id = $1::uuid */
     GROUP BY sc.owner_id, sc.sha256
  ) AS held
 GROUP BY held.owner_id
```

**Trash**, spelling T1 (from the Trash side; cheap when Trash is small, and its probe reads the new index):

```sql
SELECT COALESCE(SUM(t.size), 0)::bigint AS bytes
  FROM (
    SELECT c.sha256, MAX(c.size_bytes) AS size
      FROM drive_version v
      JOIN drive_entry e ON e.id = v.entry_id
      JOIN drive_version_chunk c ON c.version_id = v.id
     WHERE v.owner_id = $1::uuid
       AND (v.trash_group_id IS NOT NULL OR e.trashed_at IS NOT NULL)
       AND NOT EXISTS (
             SELECT 1
               FROM drive_version_chunk lc
               JOIN drive_version lv ON lv.id = lc.version_id
               JOIN drive_entry le ON le.id = lv.entry_id
              WHERE lc.owner_id = $1::uuid AND lc.sha256 = c.sha256
                AND lv.trash_group_id IS NULL AND le.trashed_at IS NULL)
     GROUP BY c.sha256
  ) AS t
```

Spelling T2 (today's shape, one pass over every chunk of the account, the joins by primary key):

```sql
SELECT COALESCE(SUM(t.size), 0)::bigint AS bytes
  FROM (
    SELECT c.sha256, MAX(c.size_bytes) AS size
      FROM drive_version_chunk c
      JOIN drive_version v ON v.id = c.version_id
      JOIN drive_entry e ON e.id = v.entry_id
     WHERE c.owner_id = $1::uuid
     GROUP BY c.sha256
    HAVING NOT BOOL_OR(v.trash_group_id IS NULL AND e.trashed_at IS NULL)
  ) AS t
```

Both equal today's `SUM(size) FROM held WHERE NOT live` (files.service.ts:879, :899): a content is Trash's exactly when
it has a version reference and none of them is live. A staging chunk never makes a content live there today
(files.service.ts:886-890 excludes one a version names), and does not here.

**Other** (replaces the `other` CTE and its `NOT IN (SELECT sha256 FROM held)`, files.service.ts:891-897):

```sql
SELECT COALESCE(SUM(o.size), 0)::bigint AS bytes
  FROM (
    SELECT MAX(a.size_bytes) AS size
      FROM attachment a
     WHERE a.owner_id = $1::uuid AND a.expired_at IS NULL
       AND (a.sha256 IS NULL
            OR (NOT EXISTS (SELECT 1 FROM drive_version_chunk c
                             WHERE c.owner_id = a.owner_id AND c.sha256 = a.sha256)
                AND NOT EXISTS (SELECT 1 FROM drive_staging_chunk sc
                                 WHERE sc.owner_id = a.owner_id AND sc.sha256 = a.sha256)))
     GROUP BY COALESCE(a.sha256, a.id::text)
  ) AS o
```

### A.4 Server changes, per file

| File | Change |
| --- | --- |
| `src/drive/drive-usage-sql.ts` | new, §A.2 |
| `src/files/files.service.ts` `driveUsage` (:875-908) | the statement at :876-900 becomes one `SELECT (drive) AS drive, (trash) AS trash, (other) AS other` of the three fragments as scalar subqueries, so the row shape `{ drive, trash, other }` (:876) and everything after :901 stay. One statement keeps `drive/drive-usage.spec.ts:22`'s stub valid. |
| `src/drive/drive-quota.service.ts` `usageByOwner` (:83-105) | builds from `driveShareSql(ownerId)`; signature and result unchanged, so its callers (:111, drive/runner-drive.controller.ts:484, users/admin.controller.ts:108, :263) do not change in stage A |
| `src/common/db-write-inventory.ts` | none: stage A adds no write |

Nothing else on the server changes in stage A: no route, no response field.

### A.5 Clients' failed-read state

The board comes first (house rule: `docs/mocks/<topic>/`, owner's OK before any web code). One board,
`docs/mocks/drive-usage-states/`, draws all four states so the owner approves once: the failed read (stage A) and
"Updating…" / "as of 14:02" (stage B3), on the gear's meter and on Files → Storage, light and dark, at the Mac and
iPhone widths too. `docs/mocks/` is left out of this sparse checkout: `git sparse-checkout add docs/mocks/drive-usage-states`
first, or stage with `git add --sparse`. A "before" screenshot of each surface is taken before any code changes, and an
"after" beside the board when done.

Copy (English, as CLAUDE.md §5 requires; `src/web/src/copyLanguage.test.ts` guards it): **"Couldn't read storage"** and
a **Retry** button.

| File | Today | Change |
| --- | --- | --- |
| `src/web/src/components/drive/DriveSettingsMenu.tsx` `Meter` (:31-34) | `if (!drive)` → "Reading storage…" for ever, no error state | read `isError` and `refetch` from the query (:33); on error "Couldn't read storage" + Retry; "Reading storage…" only while pending |
| same, `DriveSettingsMenu` (:81) | Trash size blank without data | unchanged |
| `src/web/src/pages/drive/StoragePage.tsx` (:89, :110) | the Drive card is simply absent while `drive` is undefined, loading or failed | a card with "Couldn't read storage" + Retry on error; the existing "Stored files" row keeps its own "Could not read this" (:105) |
| `src/web/src/lib/queries.ts` `driveUsageQuery` (:1987-1991) | — | unchanged in stage A |
| `src/macos/OrbitApp/Sources/OrbitApp/DriveModel.swift` `loadStorage` (:637-645) | `usage = try? await api.driveUsage()` swallows the failure; with `storageUsage` succeeding, `usage == nil && storageError == nil` and the page spins for ever | a `usageError` set from the thrown error, cleared on success |
| `src/macos/OrbitApp/Sources/OrbitApp/Views/DriveViews.swift` (:1149-1156) | `ProgressView` whenever `usage` is nil and `storageError` is nil | "Couldn't read storage" + Retry (calls `loadStorage`) when `usageError` is set |
| `src/macos/OrbitApp/Sources/OrbitApp/Views/DrivePhoneViews.swift` (:1496-1500, :1538) | the same overlay spinner | the same state, as a `Section` |
| `src/macos/OrbitKit/Sources/OrbitKit/App/DriveLogic.swift` | — | one constant for the sentence, beside `everythingElse` (:482-485), so Mac and iPhone share it |
| `DriveQuotaBlock.swift`, `Models/Drive.swift` | — | unchanged in stage A |
| Android (`DriveTrashStorage.kt:141-150`, `DriveLogic.kt`, `DriveModels.kt`) | already shows `ErrorBlock` with retry on a failed `usage()` | no code (D8); a screenshot for the record |

### A.6 Tests for stage A

| Spec | Asserts |
| --- | --- |
| `src/drive/drive-usage.pg.spec.ts` (existing cases (1)-(4) at :102-123 must pass unchanged) + new cases | (5) a content held by a live version and a trashed version is not Trash; (6) a content held only by a trashed entry's version, and one held only by a replaced version, are Trash; (7) a staging chunk whose content a trashed version names counts once, as Trash; (8) an attachment whose content a staging chunk names is not in `other`; (9) T1 and T2 answer the same bytes on that fixture; (10) `usageByOwner()` for all accounts equals `driveUsage(owner).driveBytes` for each |
| `src/drive/drive-quota.pg.spec.ts` (:151-215) | unchanged and green: the rewrite must not move a refusal |
| `src/drive/drive-usage.spec.ts` | unchanged and green (stub at :22 still answers the one statement) |
| new `src/drive/drive-usage-scale.pg.spec.ts` (shaped as `realtime/reaper-sweep-scale.pg.spec.ts`) | seeds one account with 400,000 version chunks, 30,000 staging chunks and 25,000 attachments by `generate_series`, runs `ANALYZE`; asserts each plan (`EXPLAIN (FORMAT JSON)`) names `drive_version_chunk_owner_sha256_idx`, has no `SubPlan` over a CTE scan, and `driveUsage` returns inside 5 s (a ceiling for CI, not the target; the measured times are logged) |
| `src/tasks/task-judgment-data-preserved.spec.ts` | green with 2020 and 2030 listed |
| `src/web/src/components/drive/DriveSettingsMenu.test.tsx`, `src/web/src/pages/drive/StoragePage.test.tsx` | a failed query renders "Couldn't read storage" and a Retry that refetches; a pending one renders "Reading storage…"; data renders as before |
| OrbitKit test for the new constant; `DriveModel` test if one exists for `loadStorage` | the usage failure is kept, not swallowed |

Run: `bash scripts/run-pg-spec.sh src/apiserver/src/drive/drive-usage.pg.spec.ts src/apiserver/src/drive/drive-quota.pg.spec.ts src/apiserver/src/drive/drive-usage-scale.pg.spec.ts`
(a skip is red there); `cd src/apiserver && npm test`; the full web suite `cd src/web && npm test` before landing;
`.github/workflows/client.yml` green for the Swift change (it runs on pull requests and `workflow_dispatch`).

### A.7 Measurement on a production copy — before deploying stage A, and the input to G1

**Restore** (needs the owner's go, as T16b did: docs/session-status-rehearsal.md:225). A SubAgent on orbit-prod restores
the newest base backup plus WAL into a throwaway `postgres:16` on its own Compose project and volume, in a container
with `network_mode: none` and `archive_mode=off`, the base streamed in by `cat` and the WAL copied by `cp` so the archive
is never mounted (docs/session-status-rehearsal.md:231-236, :298-302). Only counts, timings and plans with ids replaced
leave the host. The copy is removed afterwards.

**Script**: new `scripts/drive-usage-query-plans.sql`, shaped as `scripts/session-status-query-plans.sql` (psql,
`ON_ERROR_STOP`, read-only apart from the two index builds, never to be run on a database that serves). It:

1. records `SHOW work_mem`, `SHOW server_version`, and the row counts of `drive_version_chunk`, `drive_staging_chunk`,
   `attachment`;
2. picks the three largest accounts: `SELECT owner_id, count(*) FROM drive_version_chunk GROUP BY 1 ORDER BY 2 DESC LIMIT 3`;
3. **before** (no new index): for the largest account, `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)` of today's three statements
   as written at files.service.ts:876-900 and drive-quota.service.ts:88-103 (one account, all accounts), each under
   `SET statement_timeout = '330s'`; where one is cancelled, the plain `EXPLAIN` is recorded instead, to show the
   per-row `SubPlan` over `held`;
4. builds the two indexes with the statements of §A.1, recording each build's time and `pg_relation_size`; then
   `VACUUM (ANALYZE) drive_version_chunk, drive_staging_chunk` so the visibility map allows index-only reads;
5. **after**: `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)` of each §A.3 statement (Drive share one account, Drive share all
   accounts, Trash T1, Trash T2, Other, and the combined `driveUsage` statement), run three times each: the first is
   the cold figure, the median of the other two the warm one;
6. repeats step 5 for a small account, to show nothing regressed (today: 11 ms).

**What is read off each plan**: execution time; `Index Only Scan using drive_version_chunk_owner_sha256_idx` and its
`Heap Fetches` (near 0 after the vacuum; record what production's own visibility looks like with
`SELECT relallvisible, relpages FROM pg_class`); no `Sort Method: external merge  Disk`; no `SubPlan` whose child is a
`CTE Scan`; shared buffers read.

**Stage A may deploy when**, on the largest account, warm: the combined `driveUsage` statement finishes (today it does
not in 300 s) in ≤ 2 s, and the small account is not slower than before by more than noise. If not, stage A is not
done: fix the query and measure again; do not carry on to deploy.

### A.8 Commits and deploy for stage A

1. `feat(apiserver): per-account indexes on the Drive chunk tables` — §A.1 (two migrations, schema.prisma, the spec's
   list).
2. `perf(apiserver): Drive usage reads the chunk indexes, one SQL source` — §A.2-A.4, §A.6 server specs,
   `scripts/drive-usage-query-plans.sql`.
3. `docs(mocks): Drive usage states board` — the board; **stop for the owner's OK**.
4. `fix(web): the storage meter and Storage page say when the read failed` — after the OK, with before/after shots.
5. `fix(apple): Storage says when the Drive read failed` — client CI green.

Commits 1 and 2 deploy together (the apiserver applies migrations on boot; the new statements are correct without the
indexes, only slower, so a build interrupted mid-migration does not break reads). The web and Apple commits may deploy
with them or later; neither depends on the server.

Rollback: commits 2, 4 and 5 revert freely. The indexes may stay after a revert (cost: two more index writes per chunk
row); removing them is a new migration with `DROP INDEX CONCURRENTLY`, never an edit of 2020/2030.

After the deploy: confirm on production that `GET /drive/usage` for the owner returns and that the
`SlowRequestInterceptor` lines of 300,003 ms (design §1) stop; record the route's time.

## Gate G1 — the owner's decision on Q2 (design §7 step 2)

Not assumed either way. The implementer brings the owner one table from §A.7 and from production after the deploy:

| Read, largest account, warm | Before | After stage A |
| --- | --- | --- |
| Drive share, one account (`usageByOwner(id)`: every quota read past its 10 s cache, the mount's `df`) | 1.45–1.51 s | measured |
| Drive share, all accounts (Admin → Users) | 1.63 s | measured |
| `driveUsage` (Files → Storage, the gear's meter) | > 300 s | measured |
| the same three, cold | — | measured |

with the row counts, so the figures can be scaled: these reads are linear in the account's chunk rows, so ten times the
Drive is about ten times the time.

Proposed reading of "well under a second" (the owner may set other numbers):

- **Stop after stage A** only if all hold, warm, on the largest account: Drive share one account ≤ 200 ms, `driveUsage`
  ≤ 500 ms, all accounts ≤ 1 s, and the owner accepts that the time grows with the Drive.
- **A time-to-live row refreshed on read** (design §3's alternative) if the figures are a few hundred ms to about a
  second: not planned here; it would reuse `drive_usage` and §B2's read path without §B1's flags and worker, and wants
  its own short plan.
- **Go on to stage B** otherwise, or if the owner wants the read independent of the Drive's size.

The decision is recorded on the project (a ruling), with the table. Stage B does not start before it.

## Stage B1 — the stored figure in shadow (design §4, §7 step 3)

Reads stay live in B1: nothing a person or the quota sees changes.

### B1.1 Table

`prisma/migrations/2040_drive_usage/migration.sql` (number re-checked as in §A.1):

```sql
CREATE TABLE "drive_usage" (
  "owner_id"    UUID           NOT NULL,
  "drive_bytes" BIGINT         NOT NULL DEFAULT 0,
  "trash_bytes" BIGINT         NOT NULL DEFAULT 0,
  "computed_at" TIMESTAMPTZ(3),
  "stale"       BOOLEAN        NOT NULL DEFAULT false,
  CONSTRAINT "drive_usage_pkey" PRIMARY KEY ("owner_id"),
  CONSTRAINT "drive_usage_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);

-- Every account that already keeps something in its Drive starts flagged and uncomputed; the worker fills it.
INSERT INTO "drive_usage" ("owner_id", "stale")
SELECT u."id", true FROM "user" u
 WHERE EXISTS (SELECT 1 FROM "drive_version" v WHERE v."owner_id" = u."id")
    OR EXISTS (SELECT 1 FROM "drive_staging" s WHERE s."owner_id" = u."id");
```

No further index: the table has one row per account that uses Drive, and the claim reads all of it. Revisit past about
50,000 rows with a partial index `("computed_at") WHERE "stale"`.

`prisma/schema.prisma`: model `DriveUsage` (`@@map("drive_usage")`, `ownerId` `@id`, relation to `User` with
`onDelete: Cascade`, `map: "drive_usage_owner_id_fkey"`), and the back-relation on `User`. The account purge needs no
change: the row goes with `DELETE FROM "user"` (users/account-purge.ts:241), and `users/account-purge.pg.spec.ts:153`
(which looks for the account's id in every column of every table) proves it.

`src/tasks/task-judgment-data-preserved.spec.ts`: add `2040_drive_usage` to the list (:3677).

### B1.2 New code

`src/drive/drive-usage-sql.ts` gains the three write statements and one exported function; new
`src/drive/drive-usage.service.ts` holds the store and the worker; `src/drive/drive.module.ts:21-22` provides and
exports them.

```ts
/** After a Drive write committed: the account's stored usage may not count it yet. Never throws. */
export async function flagDriveUsage(prisma: PrismaService, ownerIds: readonly string[]): Promise<void>
```

The parameter is named `prisma`, not `db` or `tx`: `db-write-inventory.spec.ts:153` reads a parameter named `tx` or
`db` as "writes through its caller's transaction", and this function must be an autocommit statement of its own. It
catches and logs: a failed flag must not fail a write that has already committed (the 6-hour refresh covers it).

### B1.3 The statements, in full

**Flag** (D1, D6), one statement for one account or many:

```sql
INSERT INTO "drive_usage" ("owner_id", "stale")
SELECT u."id", true FROM "user" u WHERE u."id" = ANY($1::uuid[])
ON CONFLICT ("owner_id") DO UPDATE SET "stale" = true WHERE NOT "drive_usage"."stale"
```

An account already purged selects nothing. On the conflict path no row is inserted, so no foreign-key check runs and
nothing waits on the `user` row; only an account's first flag ever takes that check.

**Claim**, one autocommit statement, so its transaction is as short as the design asks (`$2` = batch size, 20):

```sql
WITH due AS (
  SELECT "owner_id" FROM "drive_usage"
   WHERE "stale" OR "computed_at" IS NULL OR "computed_at" < now() - interval '6 hours'
   ORDER BY "stale" DESC, "computed_at" NULLS FIRST
   LIMIT $2
   FOR UPDATE SKIP LOCKED
)
UPDATE "drive_usage" u SET "stale" = false
  FROM due WHERE u."owner_id" = due."owner_id"
RETURNING u."owner_id"
```

**Compute**, per claimed account: the Drive share for one account and the chosen Trash spelling of §A.3, as one
statement (`SELECT (…) AS drive, (…) AS trash`), so both come from one snapshot.

**Settle**:

```sql
UPDATE "drive_usage" SET "drive_bytes" = $2, "trash_bytes" = $3, "computed_at" = now()
 WHERE "owner_id" = $1::uuid
```

It does not touch `stale`: a change that committed during the computation set it again, and the next round counts it.

**Re-flag on failure**: if the computation or the settle throws, the worker runs the flag statement for that account
before going on, so a failed computation is not left looking current. (A process killed between claim and settle
cannot; see risk R1.)

### B1.4 The worker

`DriveUsageWorker` in `src/drive/drive-usage.service.ts`, built as `EmailOutboxWorker` is — the existing loop that runs
on **every** apiserver, every 15 s, with `SKIP LOCKED` (email/email-outbox.ts:104-146):

- options token with `pollMs` and `loop: false` for specs (email-outbox.ts:97-102);
- `onModuleInit` starts the first pass (:124-128); `tick` runs one pass and schedules the next with an `unref`'d
  `setTimeout` only after the pass ends, so passes never overlap in one process (:136-146);
- `onModuleDestroy` clears the timer and awaits the pass in flight (:130-134), which also stops the loop between
  accounts;
- no `ControlPlaneLeader`: this is not a singleton sweep (the file retention sweep is, files/file-retention-sweep.ts:115);
  `SKIP LOCKED` and the cleared flag are what keep two apiservers off one account;
- `pass()`: claim up to 20, compute and settle each in turn, repeat until a claim returns none or the process is
  stopping. Public, so a spec drives it (`drain` at email-outbox.ts:154 is the model).

Interval constant `DRIVE_USAGE_POLL_MS = 15_000`; refresh `6 hours` in the claim.

### B1.5 Every writer that flags — the checklist

The flag call goes **after** the unit's `withTransactionRetry` resolves, never inside its closure
(`db-write-inventory.spec.ts:397`, "a transaction writes through its own client and no other", and :430, "nothing
outside the database happens inside a retried transaction", hold that). In a method that commits a batch per loop turn,
the flag is inside the loop, after each committed batch, so a process that dies mid-loop has flagged what it committed.

- [ ] `DriveService.commit` — drive/drive.service.ts:849; flag at :988, when `!outcome.replayed`. Covers the writes at
      :919, :921, :928, :962-966, :975-983, `finishCommit` (:993; staging chunks deleted :1018), `insertChunks` (:1685),
      `replaceVersion` (:1698, the replaced version to Trash) and `createInTrash` (:1734).
- [ ] `DriveService.rename` → `renameOnto` — :1110; target's version to Trash :1114, versions moved :1115, source entry
      deleted :1130. Flag in `rename` after :1091, on the path that took `renameOnto` (:1075) only: a plain rename moves
      no bytes.
- [ ] `DriveService.moveToTrash` — :1150; `trashed_at` written :1176-1178 and by `markUnder` (:1931, :1962). Flag after
      :1202.
- [ ] `DriveService.finishTrash` — :1253; flag after each batch, at :1271. `finishStoppedTrash` (:1281) reaches it
      through :1288 and needs no call of its own.
- [ ] `DriveService.restoreGroup` — :1300; entries :1336-1338, `restoreUnder` (:1981, :2018, :2021), a VERSION group
      through `restoreAsCurrent` (:1319, :1712). Flag after each batch, at :1358.
- [ ] `DriveService.restoreItem` — :1375; :1398-1400. Flag after each batch, at :1414.
- [ ] `DriveService.restoreVersion` — :1425; as CURRENT `restoreAsCurrent` (:1444), as COPY a new version and its chunk
      rows (:1457-1463). Flag at :1467.
- [ ] `DriveService.deleteGroup` — :1472; `deleteTrashVersions` (:1895, the `DELETE` at :1898) and `deleteTrashLeaves`
      (:1859, the `DELETE` at :1882, whose cascade takes versions, chunk rows and bound stagings). Flag after each batch,
      after :1488. It writes no `drive_change` row.
- [ ] `DriveService.deleteVersion` — :1494; `DELETE` at :1501. Flag after :1503. No `drive_change` row.
- [ ] `DriveService.emptyTrash` — :1508; :1513-1514. Flag after each batch, after :1519. No `drive_change` row.
- [ ] `DriveChunksService.putChunk` — drive/drive-chunks.service.ts:83; the chunk row upsert :138. Flag after the
      `try` at :137-150, beside `noteAdded` (:151).
- [ ] `DriveUploadsService.abandon` — drive/drive-uploads.service.ts:158; the staging `DELETE` :160 (chunk rows go by
      cascade). Flag after :160.
- [ ] `FileRetentionSweep.removeIdleStagings` — files/file-retention-sweep.ts:177; the statement at :181-191 becomes
      `$queryRaw` with `RETURNING owner_id`, `removed` is the row count, and each batch flags the distinct owners it
      returned. `tombstoneDue` (:235-254) is **not** changed (D5b).

Declared exempt in the census, each with its reason:

- `DriveService.createFile` (:797) — an empty first version, no chunk row;
- `DriveChunksService.openStaging` (drive-chunks.service.ts:60) — a staging with no chunk yet;
- `RunnerDriveController.keepalive` (drive/runner-drive.controller.ts:284) — `touched_at` and `dirty` only;
- `DriveService.removeEmptyFolder` (:1214; :1233, :1238) — an empty folder, or one whose every item is already in Trash;
  it refuses a folder with a live entry or an open upload (:1226-1228);
- `eraseRows` in users/account-purge.ts (:232-233) — the account goes, and its row with it.

Callers that write only through the methods above need no call of their own and are not in the census:
`DriveUploadsService.complete` (drive-uploads.service.ts:132, :138), the runner door
(drive/runner-drive.controller.ts), `drive-chat-changes.ts`' Undo and Apply, `drive-syncs.service.ts`,
`drive-sync-fix.ts`.

### B1.6 How the census finds them

New `src/drive/drive-usage-writers.spec.ts` (no database), built as `common/db-write-inventory.spec.ts`' scan is
(:118-170): walk every non-spec `.ts` under `src/apiserver/src`, strip comments, attribute each line to
`<file>#<method>` by the same method and function patterns, and collect a line that matches any of:

- a Prisma write on a counted model: `drive(VersionChunk|StagingChunk|Version|Staging)\.(create|createMany|update|updateMany|upsert|delete|deleteMany)\(`;
- `driveEntry\.(delete|deleteMany)\(`;
- a `driveEntry` `create` / `update` / `updateMany` whose statement names `trashedAt` or `trashGroupId` (D4);
- raw SQL: `INSERT INTO|UPDATE|DELETE FROM` followed by `"?drive_(version_chunk|staging_chunk|version|staging)"?`,
  `DELETE FROM "?drive_entry"?`, and `UPDATE "?drive_entry"?` whose statement names `trashed_at`.

It asserts:

1. the set of `<file>#<method>` found equals the set the spec declares (a `DRIVE_USAGE_WRITERS` table in the spec): a
   new writer, or one that moved, fails until it is declared;
2. each declared entry is either `exempt: '<reason>'` or `flaggedBy: ['<file>#<method>', …]`, the public method(s) of
   §B1.5 whose transaction it runs in;
3. every `flaggedBy` method's source contains `flagDriveUsage(`, and that call is on a line after the method's last
   `loggedRetry(` line or, in a looping method, after the loop turn's;
4. `file-retention-sweep.ts#removeIdleStagings`'s statement contains `RETURNING owner_id`.

The scan reads files as text with `readFileSync`, as the inventory spec does; it must not shell out to `grep`.

### B1.7 The write inventory

`src/common/db-write-inventory.ts` (its spec at `db-write-inventory.spec.ts:195` fails on any write not listed):

- `STATEMENT_UNITS` (:4182), beside the Drive entries at :4238-4241:
  `drive/drive-usage-sql.ts#flagDriveUsage` (`ONE_ROW_BY_KEY`, 1; note: an upsert of the account's own row, after the
  writer's commit, many rows only for the sweep);
  `drive/drive-usage.service.ts#claim` (`MANY_ROWS`, 1; note: `SKIP LOCKED`, never waits);
  `drive/drive-usage.service.ts#settle` (`ONE_ROW_BY_KEY`, 1).
- `files/file-retention-sweep.ts#removeIdleStagings` (:4226): its statement count stays 2; the note gains the
  `RETURNING` and the flag.
- No `TRANSACTION_UNITS` entry: nothing here opens a transaction.

### B1.8 Tests for stage B1

New `src/drive/drive-usage-stored.pg.spec.ts` (worker built with `loop: false`, driven by `pass()`):

| Case | Asserts |
| --- | --- |
| T-B1.1 each kind of write | after each of: commit (new file), commit OVERWRITE, commit APPEND with `replaceTail`, `renameOnto`, trash a file, trash a folder past one batch, restore group, restore item, restore version as CURRENT and as COPY, delete version, delete group, empty Trash, chunk put, upload abandon, retention sweep of an idle staging — the row is `stale`; after one `pass()` its `drive_bytes` / `trash_bytes` equal `FilesService.driveUsage`'s and `stale` is false |
| T-B1.2 a change during a recompute | a write committed between the claim and the settle (the spec holds the computation at a hook) leaves the row `stale` with the old-snapshot figure; the next `pass()` settles it to the live figure |
| T-B1.3 the flag against a held claim | with a claim's row lock held in an open transaction, a flag waits, then sets `stale` (D6) |
| T-B1.4 first flag | an account with no row gets one, `stale`, `computed_at` NULL; `pass()` computes it |
| T-B1.5 purge | a flag for a purged account writes nothing and throws nothing; a purge removes the account's row |
| T-B1.6 two workers | two `pass()` calls at once on one database compute each flagged account once |
| T-B1.7 failure | a computation that throws leaves the row `stale` |
| T-B1.8 the refresh | a row with `computed_at` older than 6 hours and not `stale` is claimed |

Plus `src/drive/drive-usage-writers.spec.ts` (§B1.6), `common/db-write-inventory.spec.ts` green,
`users/account-purge.pg.spec.ts` green, `files/` retention sweep specs green (the `stagingsRemoved` count unchanged),
and `drive-usage-scale.pg.spec.ts` gains: one `pass()` over the 400k-chunk account settles it, time logged.

### B1.9 Commits and deploy for stage B1

1. `feat(apiserver): drive_usage table` — §B1.1.
2. `feat(apiserver): Drive writers flag the account's stored usage` — §B1.2-B1.3 (flag), §B1.5, §B1.6, §B1.7.
3. `feat(apiserver): the worker that recomputes flagged Drive usage` — §B1.4, §B1.8.

One deploy. Rollback: revert commits 3 and 2; the table may stay (unread, unwritten) and is dropped by a later
migration if stage B is abandoned. During a rolling deploy an old apiserver writes without flagging: harmless in B1,
because nothing reads the row, and the 6-hour refresh would cover it.

## Gate G2 — the stored figure on production

Not an owner decision; a check the implementer reports before B2. After B1 has run for a day:

```sql
WITH live AS (
  /* the all-accounts Drive share of §A.3 */
)
SELECT u.owner_id, u.drive_bytes, l.bytes AS live_bytes, u.stale, u.computed_at
  FROM drive_usage u FULL JOIN live l ON l.owner_id::uuid = u.owner_id
 WHERE COALESCE(u.drive_bytes, 0) IS DISTINCT FROM COALESCE(l.bytes, 0)
   AND NOT COALESCE(u.stale, true)
```

Read-only, run twice a minute apart. A row in both runs, not `stale`, is a writer that did not flag: find it, add it to
§B1.5 and the census, and do not start B2 until two runs are empty. Also record the worker's pass times from its log
and the dead-tuple count of `drive_usage` (`pg_stat_user_tables`).

## Stage B2 — reads switch to the stored figure (design §4 Reading, §5, §7 step 4)

### B2.1 The store

`DriveUsageStore` in `src/drive/drive-usage.service.ts`:

- `stored(ownerId)`: `SELECT drive_bytes, trash_bytes, computed_at, stale FROM drive_usage WHERE owner_id = $1`. A row
  with `computed_at` set is the answer. No row, or `computed_at` NULL: `recompute(ownerId)`.
- `recompute(ownerId)`: first
  `INSERT INTO drive_usage (owner_id) SELECT id FROM "user" WHERE id = $1::uuid ON CONFLICT DO NOTHING`
  (so a change that commits while it computes has a row to flag), then the compute statement of §B1.3, then the settle
  statement, and answers the figures. It does not write `stale`.
- `all()`: `SELECT owner_id, drive_bytes FROM drive_usage WHERE computed_at IS NOT NULL`.

Inventory: `drive/drive-usage.service.ts#recompute` (`ONE_ROW_BY_KEY`, 2).

### B2.2 Reads, per file

| File | Today | Change |
| --- | --- | --- |
| `src/drive/drive.controller.ts` `usage` (:74-79) | `files.driveUsage` computes everything | `driveBytes` / `trashBytes` from `stored()`, `otherBytes` from a new `FilesService.otherBytes(ownerId)` (the Other statement of §A.3, live), `totalBytes` their sum, plus `asOf` (ISO `computed_at`) and `stale`; the store fields and `quotaBytes` as now |
| `src/files/files.service.ts` | `driveUsage` (:875-908), `DriveUsage` (:100-111) | `DriveUsage` gains `asOf?: string` and `stale?: boolean`; `driveUsage` takes the stored pair as an argument and keeps the store-quota tail (:904-907) and its 3-minute cache (:79, :911); `otherBytes` added. `FilesService` gains no dependency on the Drive module |
| `src/drive/drive-quota.service.ts` `usageByOwner` (:83-105) | live for one or all | no argument: `store.all()`; with an account: `store.stored(id).driveBytes` |
| same, `usedBytes` (:108-114) | cache 10 s, else `usageByOwner(id)`; `fresh` recomputes | not fresh: the stored `drive_bytes` (cache and `noteAdded` :117-120 unchanged); `fresh` (the refusal path, :137): `store.recompute(id)`, always, then refuse on that figure after the held-content check (:139-145) — design §5 step 3 |
| `src/drive/runner-drive.controller.ts` `usage` (:480-486) | `quotaUsedBytes` from `usageByOwner` (:484) | from the stored figure; `driveBytes` stays `DriveService.usage` (drive.service.ts:626-630), live file sizes |
| `src/users/admin.controller.ts` `listUsers` (:108, :114) | live for all | `store.all()`; `?? 0` stays (D3) |
| same, `setDriveQuota` (:262-264) | `forget` then live | `forget` then the stored figure |

The response of `GET /drive/usage` only gains fields; every client ignores unknown ones (web by type, Swift `Codable`,
Kotlin `ignoreUnknownKeys`, src/android/core/src/main/kotlin/io/orbitd/android/core/protocol/Wire.kt:13).

### B2.3 Tests for stage B2

| Spec | Asserts |
| --- | --- |
| `src/drive/drive-usage-stored.pg.spec.ts` | `GET /drive/usage` answers the stored pair with `asOf` and `stale`, and `otherBytes` live (an attachment added is counted at once, with no `pass()`); an account with no row is computed once and gets a row; a write committed during that first computation leaves the row `stale` |
| `src/drive/drive-quota.pg.spec.ts` (:151-215, updated) | a write that fits is allowed on the stored figure plus `noteAdded`; a write that would not fit recomputes first (the spec sets a stale, too-high stored figure and the write is **allowed**; then a stale, too-low one and the write is **refused** with the live figure in `usedBytes`); after an Empty Trash the next refused-looking write is allowed at once, with no `pass()` |
| `src/drive/runner-drive.pg.spec.ts` | `quotaUsedBytes` is the stored figure; `driveBytes` is still live |
| `src/drive/drive-usage.spec.ts` (:19-28) | its stub is rebuilt for the two reads (the row, the Other statement); its four cases keep their assertions |
| `src/drive/drive-usage.pg.spec.ts` (:102-123) | each case runs one `pass()` before it reads; the figures do not change |
| `src/drive/drive-usage-scale.pg.spec.ts` | `GET /drive/usage` for the 400k-chunk account from the stored row in under 50 ms (design §8), the Other statement's time logged apart |
| admin specs covering `listUsers` / `setDriveQuota` | `driveUsedBytes` is the stored figure; an account with no Drive reads 0 |

### B2.4 Commit and deploy for stage B2

One commit, `feat(apiserver): Drive usage is read from the stored figure`, one deploy. Rollback: revert it; reads go
back to the live statements of stage A, which stay in `drive-usage-sql.ts` because the worker and the refusal path use
them. During a rolling deploy both read paths are correct.

After the deploy: record `GET /drive/usage` and Admin → Users times for the owner's account; watch a day for
`DRIVE_STORAGE_FULL` refusals whose `usedBytes` is under the quota (there must be none).

## Stage B2b — the attachments' share is stored too (replaces design §4 "`other_bytes` is not stored")

Measured on production after B2: `GET /drive/usage` still took 0.20–0.43 s, because the attachments' share was counted
on every read (222–258 ms for the largest account, 26,739 unexpired attachments), while the stored row read took
0.08 ms. The owner ruled that a 15 s worker round is fine for it as well.

- **Column.** `2197_drive_usage_other_bytes`: `drive_usage.other_bytes BIGINT NOT NULL DEFAULT 0`; a flagged row for
  every account with an unexpired attachment and none yet; every row flagged. The migration also fills the column with
  `otherSql`'s own statement: during a deploy's handover an apiserver of the release before may claim a flagged row and
  settle it without the column.
- **Computation.** `usageFiguresSql` (was `driveAndTrashSql`) answers `drive`, `trash` and `other` in one statement,
  one snapshot. The worker's settle and `DriveUsageStore.recompute` write all three under the same compare-and-set.
- **Flags.** Every writer of what `otherSql` reads calls `flagDriveUsage` after its commit: attachment rows made
  (`FilesService.createAttachment`, which every upload door ends in; bundles; copies for a task, a run, a re-send)
  or deleted (a task input, a discarded copy, a preview, a delete from Settings), a tombstone set (the retention
  sweep, a delete from Settings) or lifted (a pin), a `sha256` given to a row from before Drive, and the deletes
  attachments go with by cascade (a session purged by hand or by the reaper, tasks deleted, a guest's queued
  messages withdrawn). The census (`drive-usage-writers.spec.ts`) finds them the way §B1.6 finds the Drive's, and
  names the exemptions with their reasons.
- **Read.** `GET /drive/usage` answers `otherBytes` from the row, under the same `asOf` and `stale`;
  `totalBytes` stays `driveBytes + otherBytes` (`trashBytes` is part of `driveBytes`). The response's shape is
  unchanged. The store-quota S3 sum is as it was: one aggregate, kept for 3 minutes.

## Stage B3 — clients' "Updating…" and "as of" (design §6, §7 step 5)

On the board approved in stage A. Rule, the same on every client: the figure is always shown; while `stale`,
**"Updating…"** beside it, not in place of it; when `asOf` is older than 10 minutes, **"as of 14:02"** (the reader's
local time, the day added when it is not today); a failed read is stage A's state.

| File | Change |
| --- | --- |
| `src/web/src/lib/queries.ts` `DriveUsage` (:1975-1985), `driveUsageQuery` (:1987-1991) | `asOf?: string`, `stale?: boolean`; while the last answer was `stale`, `refetchInterval` 15 s, else none |
| `src/web/src/components/drive/DriveSettingsMenu.tsx` `Meter` (:31-74) | the two notes, beside the total (:56-59) |
| `src/web/src/pages/drive/StoragePage.tsx` `DriveBlock` (:47-85) | the two notes, in the head (:54-62) |
| `src/macos/OrbitKit/Sources/OrbitKit/Models/Drive.swift` `DriveUsage` (:322-344) | `asOf: Date?`, `stale: Bool?`, both optional so an older server still decodes |
| `src/macos/OrbitKit/Sources/OrbitKit/App/DriveLogic.swift` (beside `storageLegend`, :425) | `storageFreshness(_ usage:, now:) -> String?` answering "Updating…", "as of 14:02" or nil; pure, so the Linux OrbitKit tests cover it |
| `src/macos/OrbitApp/Sources/OrbitApp/Views/DriveViews.swift` `total` (called :1150), `DrivePhoneViews.swift` `total` (:1545-1570) | show it under the total; reload every 15 s while `stale` and the page is open |
| `DriveQuotaBlock.swift` | unchanged: it draws the quota state it is given |
| `src/android/core/src/main/kotlin/io/orbitd/android/core/drive/DriveModels.kt` `DriveUsage` (:152) | `asOf: String? = null`, `stale: Boolean? = null` |
| `src/android/core/src/main/kotlin/io/orbitd/android/core/drive/DriveLogic.kt` (beside `storageLegend`, :434) | `storageFreshness`, the same rule and words |
| `src/android/app/src/main/kotlin/io/orbitd/android/drive/DriveTrashStorage.kt` (:141-160) | show it under the total (:157-158); reload every 15 s while `stale` |

Tests: `DriveSettingsMenu.test.tsx` and `StoragePage.test.tsx` (stale → "Updating…" beside the figure, which is still
there; `asOf` 11 minutes old → "as of HH:MM"; 9 minutes → nothing; neither field → today's rendering exactly);
`DriveLogic` tests in OrbitKit and in the Android core for `storageFreshness` with the same table of cases, so the
three clients cannot drift; `src/web/src/copyLanguage.test.ts` green. Full web suite; `client.yml` and `android.yml`
green; before/after screenshots of each surface, and the web beside the board.

Commits: `feat(web): …`, `feat(apple): …`, `feat(android): …`, one each; they may ship apart. Rollback: revert; the
server's extra fields are ignored.

## Order, and what waits on the owner

1. Board `docs/mocks/drive-usage-states/` → **owner's OK** (blocks A.8 commits 4-5 and all of B3; nothing else).
2. Stage A server commits written and green → **owner's go for the restore** → §A.7 measured → deploy.
3. **G1: the owner decides** stop / time-to-live / go on, on the table.
4. If "go on": D1, D2 and D6 confirmed by the design's owner → B1 → G2 → B2 → B3.

Every stage is one or more whole deploys; none needs the next to be safe, and each rollback is stated in its section.
No stage turns anything on by a setting.

## Risks still open

- **R1. A process killed between claim and settle loses the flag** (the claim cleared it, design §4). The figure is
  then wrong and not marked stale until the 6-hour refresh. A graceful stop awaits the pass (§B1.4) and a thrown error
  re-flags (§B1.3), so this is a kill or an out-of-memory only; the quota never refuses on it (§B2.2). If the owner
  wants it closed: replace `stale` with two counters (`changed_seq` bumped by every flag, `counted_seq` set at settle
  to the value read at claim; stale when they differ). That costs one row write per Drive write instead of none while
  already flagged, and D6 goes.
- **R2. "Updating…" can go out before the new figure is in.** The claim clears `stale` before the computation ends, so a
  reader in that window sees the old figure unmarked, for as long as the computation takes. R1's counters fix this too.
- **R3. A flag is lost if the apiserver dies between the writer's commit and the flag**, or if the flag statement fails.
  Bounded by the 6-hour refresh; G2 shows how often it happens.
- **R4. The refusal path recomputes on every write that would not fit.** An account at its limit with a mount retrying
  chunk writes pays one full computation per refused chunk, as today's fresh read does (drive-quota.service.ts:137).
  If §A.7 shows the computation near a second, share one in-flight recompute per account per process (callers await the
  same promise); that changes no answer.
- **R5. Index-only reads depend on the visibility map.** `drive_version_chunk` rows are deleted in bursts (Empty Trash);
  until autovacuum passes, the new index's scans fetch from the heap and the measured time does not hold. §A.7 records
  `Heap Fetches` and `relallvisible`; if production's are poor, set the table's `autovacuum_vacuum_scale_factor` lower
  in a later migration.
- **R6. The first index build on production.** `CREATE INDEX CONCURRENTLY` on 366,006 rows is short, but it waits for
  every transaction older than itself; a long-running one delays the deploy's boot. §A.7 records the build time on the
  copy; check `pg_stat_activity` for old transactions before deploying.
- **R7. The Trash spelling may plan differently per account** (T1 is poor when most of a large Drive is in Trash, T2
  when Trash is small). §A.7 measures the largest account only; the scale spec should run both on a mostly-Trash
  fixture before one is chosen.
- **R8. Admin → Users shows 0 for at most one round** for an account whose first-ever Drive write has been flagged and
  not yet computed (`computed_at` NULL).
- **R9. Rolling deploy of B1/B2.** An apiserver from before B1 writes without flagging. Deploy B2 only after every
  apiserver runs B1 or later; with one apiserver handed over without a gap this holds by itself.
- **R10. Migration numbers** 2020/2030/2040 are provisional (§A.1).

## What I would change in the design, in one place

D1 (the flag creates the row), D2 (`computed_at` nullable), D3 (no "—" in Admin → Users), D4 (the census also pins
`trashed_at` writes), D5 (the 1439 and :239 citations, and the fourth read at admin.controller.ts:263), D6
(`WHERE NOT stale`), D7 (Trash spelling by measurement), D8 (no Android change in stage A) — all in §0 — and, if R1 or
R2 matter to the owner, the two counters in place of the boolean.
