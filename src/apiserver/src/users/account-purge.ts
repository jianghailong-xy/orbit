import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { fileGraceMs, offHostPruneAtFor } from '../files/file-retention';
import { messageOf } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { deleteAccountSandboxRows, purgeAccountSandboxes } from '../managed-runners/sandbox-account-deletion';
import { deleteAccountServiceRows, purgeAccountServices } from '../managed-runners/service-account-deletion';
import type { ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { SERVICE_LIFECYCLE } from '../managed-runners/service-sweep';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import { PrismaService } from '../prisma/prisma.service';
import { ControlPlaneLeader } from '../realtime/control-plane-leader';
import { ACCOUNT_PURGE_DAYS } from './account-closure';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * How long a closed account is kept before the purge erases it: long enough to look into a close somebody
 * did not mean, and well inside ACCOUNT_PURGE_DAYS, which the hourly sweep then has three weeks to meet.
 */
export const ACCOUNT_PURGE_GRACE_DAYS = 7;

/** The Activity row a purge leaves: no actor, and nothing in it that names the account or the person. */
export const ACCOUNT_PURGED_ACTIVITY = 'account.purged';

/** How often the sweep runs. A closed account waits days, so nothing waits on this. */
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;

/** How long after a start the first sweep runs, once the process has had time to take the singleton lock. */
const FIRST_SWEEP_DELAY_MS = 5 * 60 * 1000;

/** Accounts one sweep purges. Each is its own transaction; the rest wait for the next hour. */
const SWEEP_ACCOUNTS = 10;

/**
 * How long one account's transaction may run. A large account is many rows in one transaction, and its rows
 * are nobody else's to wait for: the account has been disabled for a week.
 */
const PURGE_TRANSACTION_TIMEOUT_MS = 30 * 60 * 1000;

/** How long one blob's delete may hold its row: a local unlink is at once, and a bucket gets as long as it takes. */
const DELETE_BYTES_TIMEOUT_MS = 65_000;

/**
 * Bytes an upload stamped this recently may be about to gain a row of somebody else's (`FilesService.store`
 * stamps `last_referenced_at` before the row that names them is written), so the purge leaves them; the
 * retention sweep then deletes them once its grace period has passed, as it does any bytes nothing holds.
 */
const IN_FLIGHT_UPLOAD_MS = 60 * 60 * 1000;

/** What one account's purge did. */
export interface AccountPurgeResult {
  /** Rows the explicit deletes and updates removed or cleared. The user row's cascades are not counted. */
  rows: number;
  /** Blobs whose bytes went from their store. */
  bytesDeleted: number;
  /** Blobs left to the retention sweep: still held by somebody else, just stamped, or their store unreachable. */
  bytesLeft: number;
}

/**
 * Columns on rows that are not the account's own and can still name it once everything it owned is gone:
 * another account's session approval it answered or image it sent as a guest, the server's settings it changed
 * as an administrator, and a direct-transfer grant of its own that the retention sweep has not settled yet, which
 * stays to point at the bytes its PUT may have left in the bucket. Cleared to NULL. Who decided something on the
 * account's own projects, wiki or schedules is on rows that go with those objects.
 */
const PERSON_COLUMNS: ReadonlyArray<readonly [table: string, column: string]> = [
  ['approval', 'decided_by_id'],
  ['attachment', 'uploaded_by_guest_id'],
  ['dingtalk_deployment_setting', 'updated_by_id'],
  ['dispatch_pause', 'updated_by_id'],
  ['drive_direct_grant', 'owner_id'],
  ['email_outbox', 'created_by_id'],
  ['email_settings', 'updated_by_id'],
  ['feishu_deployment_setting', 'updated_by_id'],
  ['github_app_config', 'updated_by_id'],
  ['model_tier_adaptive_state', 'updated_by_id'],
  ['model_tier_event', 'actor_id'],
  ['model_tier_event', 'undone_by_id'],
  ['runner_link_revocation', 'owner_id'],
  ['runner_link_switch', 'updated_by_id'],
  ['sandbox_deployment_setting', 'updated_by_id'],
  ['sign_in_provider', 'updated_by_id'],
  ['workspace_permission_rule', 'created_by_id'],
];

/**
 * Erasing a closed account (users/account-closure.ts closes it; the apps promise the rest is erased within
 * ACCOUNT_PURGE_DAYS). Once an account has been closed for ACCOUNT_PURGE_GRACE_DAYS, one transaction deletes
 * every row it owns and then its `user` row, and records one `account.purged` Activity row that names
 * nobody; after the commit, the bytes of its attachments and Drive files go from the store unless another
 * row still holds the same content.
 *
 * Before the transaction, because it calls Kubernetes: the account's sandboxes are deleted, their Pods and
 * volumes with them (managed-runners/sandbox-account-deletion.ts). While one of them cannot be, the account is
 * left as it is for the next sweep.
 *
 * The transaction, in order:
 *  1. The `user` row FOR UPDATE (the owner graph mutex, rank 10, as the closure takes it), re-read under the
 *     lock: an account not closed, or closed too recently, is left as it is.
 *  2. `orbit.account_purge` set to the account for this transaction alone: the one door through which a
 *     verification finding may go (1951).
 *  3. The account's rows pre-locked in rank order (common/lock-order.ts): workspaces (15), workspace_machines (18),
 *     lists (20), folders (25), sessions (30), projects (40), tasks (50), each in one statement sorted by id. From
 *     here on no runner, session or task write of the account can commit: each needs a row this holds.
 *     The account has been disabled since it was closed, so its runners' credentials, tokens and links
 *     are already refused; deleting the runners below also revokes their link credentials, which cuts off
 *     a runner still connected to the link gateway.
 *  4. The deletes whose foreign keys do not cascade from `user`, children before parents: managed runners,
 *     sandboxes, sessions (and their events, turns, tool calls, approvals and attachments), tasks, projects, lists,
 *     merge receipts, attachments, Drive entries and versions and trash, agents, workspace_machines, workspaces,
 *     runners, enrollment tokens.
 *  5. The `user` row, which takes every other row of the account with it through ON DELETE CASCADE.
 *  6. What has no foreign key to cascade through: the account's Activity rows (as actor, or named in a
 *     payload), its Open-list counters and project roll-up candidates (which the deletes' triggers wrote),
 *     the runner enrollments it approved, and PERSON_COLUMNS cleared where they still name it.
 *  7. The `account.purged` row.
 */
@Injectable()
export class AccountPurge implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(AccountPurge.name);
  private first?: ReturnType<typeof setTimeout>;
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<unknown>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly files: FilesService,
    /** Which process sweeps. `@Optional()` for a spec that calls `sweep` itself. */
    @Optional() private readonly leader?: ControlPlaneLeader,
    /** Null or absent: this process has no sandbox runtime, and an account that still holds a sandbox's volume waits. */
    @Optional() @Inject(SANDBOX_RUNTIME) private readonly sandboxes?: SandboxRuntime | null,
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly services?: ServiceLifecycle | null,
  ) {}

  onApplicationBootstrap(): void {
    this.first = setTimeout(() => this.tick(), FIRST_SWEEP_DELAY_MS);
    this.timer = setInterval(() => this.tick(), SWEEP_INTERVAL_MS);
    this.first.unref();
    this.timer.unref();
  }

  async onModuleDestroy(): Promise<void> {
    clearTimeout(this.first);
    clearInterval(this.timer);
    await this.running;
  }

  private tick(): void {
    if (this.leader && !this.leader.leads()) return;
    if (this.running) return;
    this.running = this.sweep()
      .then((purged) => {
        if (purged > 0) this.log.log(`purged ${purged} closed account(s)`);
      })
      .catch((error) => this.log.error(`the account purge stopped and runs again in an hour: ${messageOf(error)}`))
      .finally(() => {
        this.running = undefined;
      });
  }

  /**
   * One sweep, as of `now`: every account closed more than ACCOUNT_PURGE_GRACE_DAYS before it, oldest close
   * first, up to SWEEP_ACCOUNTS. One that fails is logged and tried again next hour; the others go on.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ACCOUNT_PURGE_GRACE_DAYS * DAY_MS);
    const due = await this.prisma.user.findMany({
      where: { closedAt: { not: null, lt: cutoff } },
      orderBy: { closedAt: 'asc' },
      select: { id: true, closedAt: true },
      take: SWEEP_ACCOUNTS,
    });
    let purged = 0;
    for (const { id, closedAt } of due) {
      const late = now.getTime() - closedAt!.getTime() > ACCOUNT_PURGE_DAYS * DAY_MS;
      try {
        const done = await this.purge(id, now);
        if (done) purged += 1;
        if (done && late) this.log.warn(`purged a closed account later than the ${ACCOUNT_PURGE_DAYS} days promised`);
      } catch (error) {
        this.log.error(`could not purge a closed account, trying again in an hour: ${messageOf(error)}`);
      }
    }
    return purged;
  }

  /**
   * Erase one closed account, if it was closed more than ACCOUNT_PURGE_GRACE_DAYS before `now`. Null when it
   * was not (open, closed too recently, or already gone).
   */
  async purge(userId: string, now: Date = new Date()): Promise<AccountPurgeResult | null> {
    const cutoff = new Date(now.getTime() - ACCOUNT_PURGE_GRACE_DAYS * DAY_MS);
    // Asked before anything outside the database is deleted; a close is never taken back, and step 1 asks again.
    if (!(await this.prisma.user.count({ where: { id: userId, closedAt: { lt: cutoff } } }))) return null;
    await purgeAccountServices(this.prisma, this.services, userId);
    await purgeAccountSandboxes(this.prisma, this.sandboxes, userId);
    // The content the account's rows name, read before they go: after the commit, these are the bytes to
    // let go of. A row written after this read cannot be the account's: it is disabled, and step 3 holds it.
    const blobs = await this.prisma.$queryRaw<Array<{ sha256: string }>>`
      SELECT sha256 FROM attachment WHERE owner_id = ${userId}::uuid AND sha256 IS NOT NULL
      UNION SELECT sha256 FROM drive_version_chunk WHERE owner_id = ${userId}::uuid
      UNION SELECT sha256 FROM drive_staging_chunk WHERE owner_id = ${userId}::uuid`;
    const rows = await withTransactionRetry(
      this.prisma,
      (tx) => this.eraseRows(tx, userId, cutoff, now),
      { ...loggedRetry(this.log, 'users.purgeAccount'), transaction: { timeout: PURGE_TRANSACTION_TIMEOUT_MS, maxWait: 60_000 } },
    );
    if (rows === null) return null;
    let bytesDeleted = 0;
    let bytesLeft = 0;
    for (const { sha256 } of blobs) {
      try {
        if (await this.deleteBytes(sha256, now)) bytesDeleted += 1;
        else bytesLeft += 1;
      } catch (error) {
        bytesLeft += 1;
        this.log.warn(`the bytes ${sha256} are left to the retention sweep: ${messageOf(error)}`);
      }
    }
    return { rows, bytesDeleted, bytesLeft };
  }

  private async eraseRows(tx: Prisma.TransactionClient, userId: string, cutoff: Date, now: Date): Promise<number | null> {
    // 1. The owner graph mutex, and the question asked again under it.
    const [held] = await tx.$queryRaw<Array<{ closed_at: Date | null }>>`
      SELECT closed_at FROM "user" WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!held?.closed_at || held.closed_at >= cutoff) return null;
    const closedDaysAgo = Math.floor((now.getTime() - held.closed_at.getTime()) / DAY_MS);

    // 2. The one door a verification finding goes through (1951), for this transaction alone.
    await tx.$executeRaw`SELECT set_config('orbit.account_purge', ${userId}, true)`;

    // 3. Everything a write of the account would need, in rank order.
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM workspace WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) w`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM workspace_machine WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) wm`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM task_list WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) l`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM session_folder WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) f`;
    await tx.$executeRaw`
      SELECT 1 FROM (SELECT id FROM session WHERE owner_id = ${userId}::uuid OR creator_id = ${userId}::uuid ORDER BY id FOR UPDATE) s`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM project WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) p`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM task WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) t`;

    // 4. What does not cascade from `user`, children first.
    let rows = 0;
    rows += await tx.$executeRaw`DELETE FROM managed_runner WHERE owner_id = ${userId}::uuid`;
    rows += await deleteAccountServiceRows(tx, userId);
    rows += await deleteAccountSandboxRows(tx, userId);
    rows += await tx.$executeRaw`DELETE FROM session WHERE owner_id = ${userId}::uuid OR creator_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM project WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task_list WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM session_merge_receipt WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task_legacy_evidence_import WHERE imported_by_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM attachment WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM drive_entry WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM drive_version WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM drive_trash_group WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM agent WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM workspace_machine WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM workspace WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM runner WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM enrollment_token WHERE owner_id = ${userId}::uuid`;

    // 5. The account, and through ON DELETE CASCADE everything else it owned.
    rows += await tx.$executeRaw`DELETE FROM "user" WHERE id = ${userId}::uuid`;

    // 6. What no foreign key reaches.
    rows += await tx.$executeRaw`
      DELETE FROM activity WHERE actor_id = ${userId}::uuid OR strpos(payload::text, ${userId}) > 0`;
    rows += await tx.$executeRaw`DELETE FROM open_list_epoch WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM project_rollup_candidate WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM device_enrollment WHERE approved_by_id = ${userId}::uuid`;
    for (const [table, column] of PERSON_COLUMNS) {
      rows += await tx.$executeRawUnsafe(`UPDATE "${table}" SET "${column}" = NULL WHERE "${column}" = $1::uuid`, userId);
    }

    // 7. That it happened, and nothing about whom.
    await tx.activity.create({
      data: { type: ACCOUNT_PURGED_ACTIVITY, payload: { closedDaysAgo, graceDays: ACCOUNT_PURGE_GRACE_DAYS, purgeDays: ACCOUNT_PURGE_DAYS } },
    });
    return rows;
  }

  /**
   * One blob's bytes, if nothing holds them any more, asked under the file_blob row's lock as the retention
   * sweep asks it (files/file-retention-sweep.ts#deleteBytes): a row naming these bytes needs that lock to
   * commit, so once the question is answered no new holder can appear before the bytes are gone and the row
   * says so. Unlike the sweep, it does not wait for the grace period: these were a closed account's, and the
   * point is that they go. Bytes another row holds, or an upload stamped within IN_FLIGHT_UPLOAD_MS, stay.
   */
  private deleteBytes(sha256: string, now: Date): Promise<boolean> {
    const grace = fileGraceMs(this.files.config);
    const stillHeldAfter = new Date(now.getTime() - grace);
    const stampedBefore = new Date(Date.now() - IN_FLIGHT_UPLOAD_MS);
    return withTransactionRetry(
      this.prisma,
      async (tx) => {
        const [blob] = await tx.$queryRaw<Array<{ storage: string }>>`
          SELECT storage FROM file_blob
           WHERE sha256 = ${sha256}
             AND bytes_deleted_at IS NULL
             AND last_referenced_at <= ${stampedBefore.toISOString()}::timestamp
           FOR UPDATE`;
        if (!blob) return false;
        const holders = await tx.attachment.count({
          where: { sha256, OR: [{ expiredAt: null }, { expiredAt: { gt: stillHeldAfter } }] },
          take: 1,
        });
        if (holders > 0) return false;
        if (await tx.driveVersionChunk.count({ where: { sha256 }, take: 1 })) return false;
        if (await tx.driveStagingChunk.count({ where: { sha256 }, take: 1 })) return false;
        const store = this.files.storeOf(blob.storage);
        if (!store) throw new Error(`this deployment has no ${blob.storage} store`);
        await store.remove(sha256);
        await tx.fileBlob.update({
          where: { sha256 },
          data: {
            releasedAt: now,
            bytesDeletedAt: now,
            offHostPruneAt: offHostPruneAtFor(blob.storage, this.files.config, now, grace),
          },
        });
        return true;
      },
      { ...loggedRetry(this.log, 'users.purgeAccountBytes'), transaction: { timeout: DELETE_BYTES_TIMEOUT_MS } },
    );
  }
}
