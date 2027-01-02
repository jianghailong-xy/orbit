import { Inject, Injectable, Logger, Optional, type OnApplicationBootstrap, type OnModuleDestroy } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { eraseBilling } from '../accounts/billing-ledger';
import { ClosedTeamWork } from '../accounts/closed-team-work';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { EMAIL_FAILED_ACTIVITY, EMAIL_SENT_ACTIVITY } from '../email/email-outbox';
import { fileGraceMs, offHostPruneAtFor } from '../files/file-retention';
import { messageOf } from '../files/file-store';
import { FilesService } from '../files/files.service';
import { deleteAccountMachineRows, purgeAccountMachines } from '../managed-runners/managed-runner-account-deletion';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { deleteAccountSandboxRows, purgeAccountSandboxes } from '../managed-runners/sandbox-account-deletion';
import { deleteAccountServiceRows, purgeAccountServices } from '../managed-runners/service-account-deletion';
import { SERVICE_DOMAINS, type ServiceDomains } from '../managed-runners/service-domains';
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

/** Whether `owner`, SQL for an account's id, is a team's. */
const isTeam = (owner: string) => `EXISTS (SELECT 1 FROM account team WHERE team.id = ${owner} AND team.kind = 'TEAM')`;

/**
 * Columns on rows that are not the account's own and can still name it once everything it owned is gone:
 * another personal account's session approval it answered or image it sent as a guest, the server's settings it changed
 * as an administrator, and a direct-transfer grant of its own that the retention sweep has not settled yet, which
 * stays to point at the bytes its PUT may have left in the bucket. Cleared to NULL, but for the rows of a team, where
 * `owner`, SQL for the owner of such a row, is one: that is the team's history (see AccountPurge). Who decided something on the
 * account's own projects, wiki or schedules is on rows that go with those objects.
 */
const PERSON_COLUMNS: ReadonlyArray<readonly [table: string, column: string, owner?: string]> = [
  ['approval', 'decided_by_id', '(SELECT s.owner_id FROM session s WHERE s.id = t.session_id)'],
  ['attachment', 'uploaded_by_guest_id', 't.owner_id'],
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
  ['workspace_permission_rule', 'created_by_id', '(SELECT w.owner_id FROM workspace w WHERE w.id = t.workspace_id)'],
];

/** When an account was closed, or null: a person's says it on their `user` row, a team on its own (docs/team-design.md §4.1). */
const CLOSED_AT = `SELECT COALESCE(u.closed_at, a.closed_at) AS closed_at FROM account a LEFT JOIN "user" u ON u.id = a.id WHERE a.id = $1::uuid`;

/** What an Activity row's payload names a piece of an account's by, and the table that says whose it is. */
const ACTIVITY_SUBJECTS: ReadonlyArray<readonly [key: string, table: string]> = [
  ['sessionId', 'session'], ['taskId', 'task'], ['projectId', 'project'], ['fromProjectId', 'project'], ['runnerId', 'runner'], ['spaceId', 'wiki_space'],
];

const activityId = (key: string) =>
  `CASE WHEN a.payload->>'${key}' ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' THEN (a.payload->>'${key}')::uuid END`;

/** The accounts an Activity row `a` names: one itself, and the owner of each thing it names. */
const ACTIVITY_OWNERS = [
  activityId('accountId'), ...ACTIVITY_SUBJECTS.map(([key, table]) => `(SELECT o.owner_id FROM "${table}" o WHERE o.id = ${activityId(key)})`),
];

/**
 * An Activity row `a` that is a team's record: it names the team, or something the team owns. Not the record of an email,
 * which holds the address it went to.
 */
const TEAM_ACTIVITY = `(a.type NOT IN ('${EMAIL_SENT_ACTIVITY}', '${EMAIL_FAILED_ACTIVITY}') AND (${ACTIVITY_OWNERS.map(isTeam).join(' OR ')}))`;

/**
 * Erasing a closed account (users/account-closure.ts closes it; the apps promise the rest is erased within
 * ACCOUNT_PURGE_DAYS). Once an account has been closed for ACCOUNT_PURGE_GRACE_DAYS, one transaction deletes
 * every row it owns and then its `user` row, and records one `account.purged` Activity row that names
 * nobody; after the commit, the bytes of its attachments and Drive files go from the store unless another
 * row still holds the same content.
 *
 * A team an owner deleted (accounts.service.ts#deleteTeam) is erased by the same steps in the same time: everything it owns
 * is its own, its audit log included, and it has no `user` row, so its `account` row stands for one in steps 1 and 5. What is
 * left is the `team.deleted` row, which names who deleted it and no id of the team's. Nothing of its members' goes with it.
 *
 * What a team owns is not the account's, whoever made it (docs/team-design.md §5, §7.4): it passed to the member who
 * asked for it or to the owners when the account was closed (auth/work-people.ts#handoverMemberWork), and stays. What
 * goes is what says who the person was, and their way in: their membership, Feishu connection, tokens, guest seats and the
 * sign-ins they answered (a runner's, `orbit login`'s, a Feishu app's), which name their machine and address. Where a
 * foreign key holds a team's row to the person, the column is cleared. A column without one (who decided, wrote,
 * confirmed or imported something, an Activity row's actor) keeps the id: once the `user` row is gone it names nobody, and
 * an approval that names no decider would read as one nobody gave.
 *
 * Before the transaction, because it calls Kubernetes: the account's sandboxes are deleted, their Pods and
 * volumes with them (managed-runners/sandbox-account-deletion.ts), and its Cloud Machines' disks
 * (managed-runners/managed-runner-account-deletion.ts). While one of them cannot be, the account is
 * left as it is for the next sweep. And, in a short transaction of its own because a team is working on those rows, what
 * its teams' work names it by through a foreign key is cleared, and its runners where a team's session ran on one it had
 * added there (`leaveTeamWork`), so that the long one below holds none of them.
 *
 * The transaction, in order:
 *  1. The `user` row FOR UPDATE (rank 10, as the closure takes it), then the `account` row (rank 12), which with the
 *     first is the owner graph mutex, and which the delete of step 5 takes. Re-read under the locks: an account not closed,
 *     or closed too recently, is left as it is.
 *  2. `orbit.account_purge` set to the account for this transaction alone: the one door through which a
 *     verification finding may go (1951).
 *  3. The account's rows pre-locked in rank order (common/lock-order.ts): workspaces (15), workspace_machines (18),
 *     lists (20), folders (25), sessions (30), projects (40), tasks (50), each in one statement sorted by id. From
 *     here on no runner, session or task write of the account can commit: each needs a row this holds.
 *     The account has been disabled since it was closed, so its runners' credentials, tokens and links
 *     are already refused; deleting the runners below also revokes their link credentials, which cuts off
 *     a runner still connected to the link gateway.
 *  4. Its billing entries, which are kept, lose who acted and why, once its usage is charged for the last time: the runs go
 *     next (accounts/billing-ledger.ts#eraseBilling). Then the deletes whose foreign keys do not cascade from `user` or `account`, children before parents: managed runners,
 *     sandboxes, sessions (and their events, turns, tool calls, approvals and attachments), tasks, projects, lists,
 *     merge receipts, attachments, Drive entries and versions and trash, agents, workspace_machines, workspaces,
 *     runners, enrollment tokens.
 *  5. The `user` row, and through the trigger user_personal_account_delete (2342) its PERSONAL `account` row; a team's
 *     `account` row itself. Every other row of the account goes with one of the two, through ON DELETE CASCADE.
 *  6. What has no foreign key to cascade through: the account's Activity rows (as actor, or named in a
 *     payload) that are no team's record, the record of an email to an invitation that is gone, which the closure deletes
 *     by the person's address, its Open-list counters and project roll-up candidates (which the deletes' triggers wrote),
 *     the runner enrollments and chat app setups decided in it, and PERSON_COLUMNS cleared where they still name it.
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
    /** Null or absent: this process has no hosted services runtime, and an account with unpurged services waits. */
    @Optional() @Inject(SERVICE_LIFECYCLE) private readonly services?: ServiceLifecycle | null,
    /** Null or absent: managed runners are off, and an account whose Cloud Machine still has its disk waits. */
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) private readonly machines?: ManagedRunnerRuntime | null,
    /** Stops what a deleted team still has running or due, until it is erased. */
    @Optional() private readonly closedTeams?: ClosedTeamWork,
    /** Null or absent: custom app domains are off. */
    @Optional() @Inject(SERVICE_DOMAINS) private readonly serviceDomains?: ServiceDomains | null,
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
   * first, up to SWEEP_ACCOUNTS. One that fails is logged and tried again next hour; the others go on. A deleted team
   * not due yet has what it still has running stopped.
   */
  async sweep(now: Date = new Date()): Promise<number> {
    const cutoff = new Date(now.getTime() - ACCOUNT_PURGE_GRACE_DAYS * DAY_MS);
    const teams = await this.prisma.account.findMany({
      where: { closedAt: { not: null } }, orderBy: { closedAt: 'asc' }, select: { id: true, closedAt: true },
    });
    for (const { id } of teams) await this.closedTeams?.stop(id);
    const people = await this.prisma.user.findMany({
      where: { closedAt: { not: null, lt: cutoff } },
      orderBy: { closedAt: 'asc' },
      select: { id: true, closedAt: true },
      take: SWEEP_ACCOUNTS,
    });
    const due = [...people, ...teams.filter((team) => team.closedAt! < cutoff)]
      .sort((a, b) => a.closedAt!.getTime() - b.closedAt!.getTime()).slice(0, SWEEP_ACCOUNTS);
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
    const [found] = await this.prisma.$queryRawUnsafe<Array<{ closed_at: Date | null }>>(CLOSED_AT, userId);
    if (!found?.closed_at || found.closed_at >= cutoff) return null;
    await purgeAccountServices(this.prisma, this.services, userId, this.serviceDomains);
    await purgeAccountSandboxes(this.prisma, this.sandboxes, userId);
    await purgeAccountMachines(this.prisma, this.machines, userId);
    // The content the account's rows name, read before they go: after the commit, these are the bytes to
    // let go of. A row written after this read cannot be the account's: it is disabled, and step 3 holds it.
    const blobs = await this.prisma.$queryRaw<Array<{ sha256: string }>>`
      SELECT sha256 FROM attachment WHERE owner_id = ${userId}::uuid AND sha256 IS NOT NULL
      UNION SELECT sha256 FROM drive_version_chunk WHERE owner_id = ${userId}::uuid
      UNION SELECT sha256 FROM drive_staging_chunk WHERE owner_id = ${userId}::uuid`;
    const left = await withTransactionRetry(
      this.prisma,
      (tx) => this.leaveTeamWork(tx, userId, cutoff),
      loggedRetry(this.log, 'users.purgeAccountTeamWork'),
    );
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
    return { rows: rows + left, bytesDeleted, bytesLeft };
  }

  /**
   * Clear the person's id, and their runners', where a foreign key holds a team's work to them, and answer how many rows that
   * was. The keys but `session.creator_id` would do it themselves when that row goes (ON DELETE SET NULL). Locks in rank order
   * (common/lock-order.ts): the `user` row (10), the teams (12), then their sessions (30), whose turns go with them,
   * projects (40), tasks (50) and schedules, each in one statement sorted by id.
   */
  private async leaveTeamWork(tx: Prisma.TransactionClient, userId: string, cutoff: Date): Promise<number> {
    const [held] = await tx.$queryRaw<Array<{ closed_at: Date | null }>>`
      SELECT closed_at FROM "user" WHERE id = ${userId}::uuid FOR UPDATE`;
    if (!held?.closed_at || held.closed_at >= cutoff) return 0;
    const teams = (await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM account
       WHERE kind = 'TEAM' AND id IN (SELECT account_id FROM account_member WHERE user_id = ${userId}::uuid)
       ORDER BY id FOR UPDATE`).map(({ id }) => id);
    if (teams.length === 0) return 0;
    await tx.$executeRaw`
      SELECT 1 FROM (SELECT s.id FROM session s
        WHERE s.owner_id = ANY (${teams}::uuid[])
          AND (${userId}::uuid IN (s.creator_id, s.requested_by_id, s.responsible_id)
               OR s.assigned_runner_id IN (SELECT r.id FROM runner r WHERE r.owner_id = ${userId}::uuid)
               OR EXISTS (SELECT 1 FROM conversation_turn c WHERE c.session_id = s.id AND c.sent_by_id = ${userId}::uuid))
        ORDER BY s.id FOR UPDATE) held`;
    let rows = await tx.$executeRaw`
      UPDATE session SET creator_id = NULLIF(creator_id, ${userId}::uuid), requested_by_id = NULLIF(requested_by_id, ${userId}::uuid),
             responsible_id = NULLIF(responsible_id, ${userId}::uuid)
       WHERE owner_id = ANY (${teams}::uuid[]) AND ${userId}::uuid IN (creator_id, requested_by_id, responsible_id)`;
    rows += await tx.$executeRaw`
      UPDATE session SET assigned_runner_id = NULL
       WHERE owner_id = ANY (${teams}::uuid[]) AND assigned_runner_id IN (SELECT id FROM runner WHERE owner_id = ${userId}::uuid)`;
    rows += await tx.$executeRaw`
      UPDATE conversation_turn SET sent_by_id = NULL
       WHERE sent_by_id = ${userId}::uuid AND session_id IN (SELECT id FROM session WHERE owner_id = ANY (${teams}::uuid[]))`;
    for (const table of ['project', 'task', 'schedule']) {
      const theirs = `owner_id = ANY ($2::uuid[]) AND $1::uuid IN (requested_by_id, responsible_id)`;
      await tx.$executeRawUnsafe(`SELECT 1 FROM (SELECT id FROM "${table}" WHERE ${theirs} ORDER BY id FOR UPDATE) held`, userId, teams);
      rows += await tx.$executeRawUnsafe(
        `UPDATE "${table}" SET requested_by_id = NULLIF(requested_by_id, $1::uuid), responsible_id = NULLIF(responsible_id, $1::uuid) WHERE ${theirs}`,
        userId, teams);
    }
    return rows;
  }

  private async eraseRows(tx: Prisma.TransactionClient, userId: string, cutoff: Date, now: Date): Promise<number | null> {
    // 1. The owner graph mutex, and the question asked again under it.
    await tx.$executeRaw`SELECT 1 FROM "user" WHERE id = ${userId}::uuid FOR UPDATE`;
    await tx.$executeRaw`SELECT 1 FROM account WHERE id = ${userId}::uuid FOR UPDATE`;
    const [held] = await tx.$queryRawUnsafe<Array<{ closed_at: Date | null }>>(CLOSED_AT, userId);
    if (!held?.closed_at || held.closed_at >= cutoff) return null;
    const closedDaysAgo = Math.floor((now.getTime() - held.closed_at.getTime()) / DAY_MS);

    // 2. The one door a verification finding goes through (1951), for this transaction alone.
    await tx.$executeRaw`SELECT set_config('orbit.account_purge', ${userId}, true)`;

    // 3. Everything a write of the account would need, in rank order.
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM workspace WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) w`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM workspace_machine WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) wm`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM task_list WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) l`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM session_folder WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) f`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM session WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) s`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM project WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) p`;
    await tx.$executeRaw`SELECT 1 FROM (SELECT id FROM task WHERE owner_id = ${userId}::uuid ORDER BY id FOR UPDATE) t`;

    // 4. What does not cascade from `user` or `account`, children first; and a team's Activity before what says it is the
    //    team's has gone, since a row of it may name only a session or a task, and a member as its actor.
    let rows = await tx.$executeRawUnsafe(
      `DELETE FROM activity a USING account team WHERE team.id = $1::uuid AND team.kind = 'TEAM' AND team.id IN (${ACTIVITY_OWNERS.join(', ')})`, userId);
    rows += await eraseBilling(tx, userId, now);
    rows += await deleteAccountMachineRows(tx, userId);
    rows += await deleteAccountServiceRows(tx, userId);
    rows += await deleteAccountSandboxRows(tx, userId);
    rows += await tx.$executeRaw`DELETE FROM session WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM project WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task_list WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM session_merge_receipt WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM task_legacy_evidence_import WHERE owner_id = ${userId}::uuid`;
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
    rows += await tx.$executeRaw`DELETE FROM account WHERE id = ${userId}::uuid AND kind = 'TEAM'`;

    // 6. What no foreign key reaches.
    rows += await tx.$executeRawUnsafe(
      `DELETE FROM activity a WHERE (a.actor_id = $1::uuid OR strpos(a.payload::text, $1::text) > 0) AND ${TEAM_ACTIVITY} IS NOT TRUE`, userId);
    rows += await tx.$executeRawUnsafe(
      `DELETE FROM activity a WHERE a.type IN ('${EMAIL_SENT_ACTIVITY}', '${EMAIL_FAILED_ACTIVITY}') AND a.payload->>'inviteId' IS NOT NULL
          AND NOT EXISTS (SELECT 1 FROM account_invite i WHERE i.id = ${activityId('inviteId')})`);
    rows += await tx.$executeRaw`DELETE FROM open_list_epoch WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM project_rollup_candidate WHERE owner_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM device_enrollment WHERE ${userId}::uuid IN (approved_by_id, account_id)`;
    rows += await tx.$executeRaw`DELETE FROM feishu_setup_session WHERE account_id = ${userId}::uuid`;
    rows += await tx.$executeRaw`DELETE FROM dingtalk_setup_session WHERE account_id = ${userId}::uuid`;
    for (const [table, column, owner] of PERSON_COLUMNS) {
      rows += await tx.$executeRawUnsafe(
        `UPDATE "${table}" t SET "${column}" = NULL WHERE t."${column}" = $1::uuid${owner ? ` AND NOT ${isTeam(owner)}` : ''}`, userId);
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
