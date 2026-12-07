# Drive usage, stored per account — plan

Status: revised after review (2026-12-01). The owner asked for option 2 of the 12-01 storage review: keep each account's
Drive usage as a stored figure instead of adding it up on every request. The first draft was reviewed by Claude Fable 5.2
(SubAgent run 3575Imnhw5DNgyfLyH3Ri, verdict "approve with changes"); §10 lists what changed. Paths are under
`src/apiserver/`.

## 1. Why

`GET /drive/usage` (Files → Storage, the Drive gear's meter) adds the whole account up on every request
(`FilesService.driveUsage`, src/files/files.service.ts). Measured on production on 2026-12-01:

| Read | Account | Time |
| --- | --- | --- |
| `driveUsage` (drive + Trash + everything else) | owner: 363,339 version chunks, 32,348 staging chunks, 24,498 live attachments | **never finishes**: cut at 300 s (three `SlowRequestInterceptor` lines, `300003ms`), and over 300 s in `psql` |
| `driveUsage` | a small account: 2,667 version chunks, 239 attachments | 11 ms |
| `DriveQuotaService.usageByOwner(id)` (drive share only) | owner | 1.45–1.51 s |
| `usageByOwner()` (every account, Admin → Users) | all | 1.63 s |

Causes:

1. **`other` excludes Drive content row by row.** `sha256 NOT IN (SELECT sha256 FROM held)` ran as a correlated scan of the
   `held` CTE per attachment row (24,498 × ~352,000). `NOT IN` can be a hashed subplan, but most likely `held` (~352k rows)
   does not fit `work_mem`, so the planner falls back to the per-row form.
2. **No per-account order on the chunk tables.** `drive_version_chunk` and `drive_staging_chunk` are indexed by
   `(version_id|staging_id, idx)` and `sha256` only, so a per-account read is a sequential scan, and the `GROUP BY sha256`
   sort spills ~35 MB to disk. (The owner holds 363,339 of the 366,006 rows: an `(owner_id, sha256)` index buys order and
   index-only reads, not selectivity.)
3. **Nothing is kept between reads.** Each page open, each Drive write whose in-process usage cache is older than 10 s
   (`DriveQuotaService`), and each Admin → Users load recomputes from scratch.

The web meter shows "Reading storage…" with no error state, so a request that dies at 300 s reads as forever loading.

## 2. Which kind of stored figure

| | A. Exact counter, kept on every write | B. Snapshot, recomputed in the background (chosen) |
| --- | --- | --- |
| Stored | per account and content, reference counts for version / staging / Trash, and running totals | per account: the last computed `drive_bytes`, `trash_bytes`, when, and a stale flag |
| Writers to change | every path that adds or removes chunk rows, through every cascade (session, turn and task deletes cascade to attachments, schema.prisma:3758, :3763, :3771) | the Drive writers set a flag after they commit; a missed one is fixed by the periodic refresh |
| Risk | "each content once" makes every add and remove conditional on the last reference; a missed writer is permanently wrong | stale for up to the refresh delay after a change |

**B.** The review agreed: A would need reference counts through every cascade above. The quota keeps its current contract
(bounded overshoot, and never refuses on a stale figure, §5).

## 3. Step 1 — make the computation cheap (ships on its own, fixes the 300 s timeouts)

**Indexes**, built `CONCURRENTLY` in migrations of their own (as 1439_drive_entry_name_trgm and
1634_session_released_failed_idx do):

- `drive_version_chunk (owner_id, sha256) INCLUDE (size_bytes)`
- `drive_staging_chunk (owner_id, sha256) INCLUDE (size_bytes)`

No `version_id` in the `INCLUDE`: only `driveUsage`'s live / Trash split needs the version, and that split joins versions
by primary key. `attachment` keeps its `(owner_id)` index (schema.prisma:3810): enough for 24k rows.

**Queries** (one TypeScript source for both, so they cannot drift):

- Drive share: aggregate chunks by `(owner_id, sha256)` straight from the new index. `usageByOwner` drops its two joins to
  `drive_version` and `drive_entry` (drive-quota.service.ts:92-93): every version chunk has its version and every version its
  entry (the foreign keys cascade, schema.prisma:3914, :4010), so the joins only cost time.
- Staging: the same, with `NOT EXISTS` probing `drive_version_chunk (owner_id, sha256)` directly rather than the `held` CTE.
- Trash: chunks held only by Trash content — versions with a `trash_group_id` or of a trashed entry, and no live reference.
- `other` (attachments): `NOT EXISTS` probing both chunk indexes per attachment row (24k index probes), not the CTE.

**Measured, not promised.** The 1 s target for the largest account is unproven: run each query on a production copy (a
pgbackup restore, as T16b did) before and after, and record the plans. Decision point (§7): if the Drive share takes well
under a second, a time-to-live row refreshed on read may be enough, and §4's flags can wait.

**Clients' error state** ships with step 1: the web meter and Storage page show "Couldn't read storage" with Retry on a
failed read, never an endless "Reading storage…"; the Mac, iPhone and Android Storage pages likewise.

## 4. Step 2 — the stored figure

Table `drive_usage`:

| Column | Meaning |
| --- | --- |
| `owner_id` uuid PK → user ON DELETE CASCADE | the account purge removes it with the account (src/users/account-purge.ts:241) |
| `drive_bytes`, `trash_bytes` bigint | the Drive share and its Trash part, as §3 computes them |
| `computed_at` timestamptz | when that computation ran |
| `stale` boolean | a change may not be counted yet |

`other_bytes` is **not** stored: attachments are computed live on each read (§3, 24k probes), which removes every attachment
writer and every cascade from attachments from this design.

**Flagging a change.** After a Drive writer's transaction **commits**, it runs `UPDATE drive_usage SET stale = true WHERE
owner_id = $1`. It is an `UPDATE` only: no row means nothing to correct (the reader or worker creates rows), and a flag
racing an account purge cannot fail a foreign key. It is outside the writer's transaction, so one account's commits never
queue on this row. The writers (12-01 survey and review):

- `DriveService.commit` / `finishCommit` (new version chunks; OVERWRITE moves the replaced version to Trash),
  `renameOnto` (trashes the target's version, deletes the source entry, src/drive/drive.service.ts:1113, :1130),
  `restoreVersion`, `moveToTrash` / `finishTrash` / `finishStoppedTrash`, `restoreGroup` / `restoreItem`, `deleteGroup`,
  `deleteVersion`, `emptyTrash` and its purge batches (drive.service.ts:1882, :1898);
- `DriveChunksService.putChunk` (staging bytes) and `DriveUploadsService.abandon`;
- the retention sweep's staging deletes (src/files/file-retention-sweep.ts:182, :239), cross-account: they gain
  `RETURNING owner_id` and flag each owner they touched.

`deleteVersion`, `deleteGroup` and `emptyTrash` write no `drive_change` row, so the change feed cannot stand in for these
flags. A census spec pins the list (as db-write-inventory.spec.ts pins writes): every write to `drive_version_chunk`,
`drive_staging_chunk`, `drive_version`, `drive_staging` and every delete of `drive_entry` must sit in a method that flags.

**Recomputing.** A worker on every apiserver, every 15 s:

1. In one short transaction, claim up to N rows `WHERE stale OR computed_at < now() - interval '6 hours'` with
   `FOR UPDATE SKIP LOCKED`, set `stale = false` on them, and commit. Clearing at the claim, not after computing, means a
   change that commits during the computation sets `stale` again and is picked up next round: no timestamp comparison, no
   lost flag.
2. For each claimed account, compute §3 and `UPDATE … SET drive_bytes, trash_bytes, computed_at = now()`.

A burst of writes (a folder upload) flags one row many times and costs one recompute per round. The 6-hour refresh is the
safety net for any writer a flag misses.

**Reading.**

- `GET /drive/usage`: the stored `drive_bytes` / `trash_bytes`, `other_bytes` computed live, `asOf` = `computed_at`, and
  `stale`. No row yet: compute once synchronously, insert the row, answer.
- Admin → Users: all rows in one query; an account with no row shows "—" and gets a row on its next Drive read.
- The mount's `df`: its `driveBytes` stays live file sizes from `drive_entry` (DriveService.usage, drive.service.ts:626-630);
  only `quotaUsedBytes` (runner-drive.controller.ts:482-485) moves to the stored figure.
- The S3 store total keeps its own 3-minute cache.

## 5. The quota check

`DriveQuotaService.assertRoom(owner, add)` keeps today's shape (drive-quota.service.ts):

1. `used` = the stored `drive_bytes` plus what this apiserver has accepted since it read it (the existing in-process
   `noteAdded`, drive-quota.service.ts:117). No delta table: concurrent apiservers can pass the limit by what they carry,
   which the design already accepts.
2. Fits → allow.
3. Would not fit → **always** recompute now from §3 (as today's fresh read before refusing, drive-quota.service.ts:137),
   store it, and refuse only on that figure, after the existing check that the account does not already hold the chunk's
   content (drive-quota.service.ts:139-145). A stale or missed flag can let a write past the limit, never refuse one.

(The first draft said the check ran "in the chunk's transaction" and that the held-content check ran on every chunk: neither
is so. `assertRoom` runs before the body is read, on the declared size (drive-chunks.service.ts:109); the chunk row is a bare
upsert (:138); the held-content check runs only on the refusal path.)

## 6. Clients

- Web meter and Storage page: show the stored figure at once; while `stale`, "Updating…" beside it (not in place of it);
  `asOf` older than 10 minutes as "as of 14:02"; a failed read as "Couldn't read storage" with Retry (step 1).
- Mac, iPhone, Android Storage: the same states.

## 7. Rollout

1. **§3**: concurrent indexes, query rewrite, the joins dropped, the clients' error state. Deploys on its own and ends the
   300 s timeouts. Verify on a production copy first.
2. **Decide on measurement**: if the computation is well under a second for the largest account, consider a time-to-live
   row refreshed on read instead of §4's flags and worker; otherwise go on.
3. **§4 in shadow**: table, flags after commit, census spec, worker; reads stay live, and a spec compares the stored
   figure with a full recompute after scripted write sequences.
4. **Switch reads** (`/drive/usage`, Admin → Users, the runner's `quotaUsedBytes`, the quota check) to the stored figure.
5. **Clients'** "Updating…" and "as of" states.

## 8. Tests

- pg spec: after each kind of write (commit, overwrite, `renameOnto`, trash, restore, delete version, delete group, empty
  Trash, chunk put, upload abandon, retention sweep), the worker's figure equals a full recompute.
- pg spec: a change committed while a recompute runs leaves the row stale, and the next round settles it.
- pg spec: the refusal path recomputes before refusing; a delete frees room at once.
- pg spec: a flag for an account being purged does nothing and fails nothing.
- Scale spec (as reaper-sweep-scale): 400k version chunks, 30k staging chunks, 25k attachments on one account; record the
  §3 timings, and `/drive/usage` from the stored row under 50 ms.
- The census spec of §4.

## 9. Open questions for the owner

- Q1. Refresh delay: a 15 s worker round means a delete shows within ~15 s plus the computation. Fine for a meter?
- Q2. Step 2 of the rollout: willing to stop after step 1 if the measured computation is fast enough?

## 10. Changes from the first draft (review 3575Imnhw5DNgyfLyH3Ri)

1. Flags are set after the writer commits and cleared when the worker claims the row; the draft compared `now()`
   timestamps, which are transaction start times, and could lose a change committed during a recompute.
2. A refusal always recomputes first; the draft refused on a "current" row, which a missed flag would make wrong for hours.
3. No `drive_usage_delta` table: it had a delete race and was never written for accounts without a limit; the in-process
   `noteAdded` stays.
4. `other_bytes` is computed live, not stored: no attachment writers or cascades to track (the draft listed too few:
   sessions.service.ts, auto-retry.service.ts, tasks.service.ts and attachments.service.ts write attachments too).
5. `renameOnto` and `putChunk` added as writers; the sweeps return the owners they touched.
6. The `df` and quota-check descriptions corrected (§4, §5).
7. Indexes built `CONCURRENTLY`; `version_id` out of the `INCLUDE`; the joins dropped from `usageByOwner`; `NOT EXISTS`
   probes the chunk indexes, not the CTE. The 202 response and the `computing_until` lease are gone (`SKIP LOCKED` claims).
