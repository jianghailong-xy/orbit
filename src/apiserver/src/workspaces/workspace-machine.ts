/**
 * The machine pool's P0 write layer (docs/workspace-machines-design.md §3.3, §6.2; plan T2).
 *
 * Until `ORBIT_MULTI_MACHINE_READS` is on, every server read still goes through the legacy `Workspace` columns
 * (`runnerId`, `workDir`, `autoCreateWorkDir`, `autoInitGit`, `clone*`, `workDir*`). Those columns are a MIRROR of the
 * workspace's `mirrorMachine` — its lowest-position active `WorkspaceMachine` row — and every writer of them keeps the
 * two in agreement inside one transaction:
 *
 *   - A writer whose input is shaped like the legacy columns (workspace create, PATCH of runner / workDir /
 *     autoInitGit, a new workspace made with its session) writes `Workspace` and then calls
 *     `reconcileMachineFromWorkspace`, which brings the mirror machine row to the same values.
 *   - A writer that is about one machine (a clone report, a clone retry, a directory probe) writes the machine row and
 *     then calls `mirrorOntoWorkspace`, which copies the mirror machine back onto `Workspace`.
 *
 * During the rolling deploy an N-1 replica still writes `Workspace` alone. Its write is the newest truth for the
 * mirror columns (an N-1 replica cannot attach a second machine), so the next directory probe of that workspace finds
 * the disagreement (`machineDriftSql`) and `reconcileMachineDrift` folds the legacy columns into the machine row.
 */
import { ConflictException, Logger } from '@nestjs/common';
import { Prisma, type PrismaClient, type WorkspaceMachine } from '@prisma/client';

import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import { machinesTaking, machineTakesSql } from '../runners/added-runner';
import { VISIBLE_WORKSPACE } from './visible-workspace';

const logger = new Logger('WorkspaceMachine');

export function multiMachineReads(): boolean {
  return process.env.ORBIT_MULTI_MACHINE_READS === 'true' || process.env.ORBIT_MULTI_MACHINE_READS === '1';
}

type MachineReader = Pick<Prisma.TransactionClient, 'workspaceMachine'>;

/** A legacy runner write has no way to say which machine it means. */
export async function legacyGithubMachine(
  db: MachineReader,
  workspace: { id: string; source: string },
  write: { runnerId?: string; workDir?: string },
) {
  if (workspace.source !== 'GITHUB' || (write.runnerId === undefined && write.workDir === undefined)) return null;
  const machines = await db.workspaceMachine.findMany({
    where: { workspaceId: workspace.id, deletedAt: null, workspace: VISIBLE_WORKSPACE }, orderBy: { id: 'asc' }, take: 2,
  });
  if (machines.length > 1) throw new ConflictException({
    code: 'USE_WORKSPACE_MACHINES_API',
    message: 'Use the workspace machines API to change an individual machine.',
  });
  return machines[0] ?? null;
}

/** Lowest position first; two rows at one position (never written by this layer) go by age, then id. */
const MIRROR_ORDER: Prisma.WorkspaceMachineOrderByWithRelationInput[] = [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }];

/**
 * The machine the legacy `Workspace` columns mirror: the lowest-position active row, whatever its scheduling mode.
 * For keeping the mirror only (§6.2) — an automatic feature picks `primaryAutoMachine`, never this.
 */
export function mirrorMachine(db: MachineReader, workspaceId: string): Promise<WorkspaceMachine | null> {
  return db.workspaceMachine.findFirst({ where: { workspaceId, deletedAt: null }, orderBy: MIRROR_ORDER });
}

/**
 * The machine every single-runner automatic feature (R9: wiki repo ops, conditions, schedule start checks, main
 * checkout, …) runs on: the lowest-position active `AUTO` row. A `MANUAL` machine is never returned, even when it is
 * the first one; with no `AUTO` machine the answer is null and the feature waits. Nor is one on a member's own runner
 * that is not open to the team (runners/added-runner.ts), unless `person`, whom the work is for, is that member.
 */
export function primaryAutoOf(person?: string | null) {
  return {
    where: { deletedAt: null, schedulingMode: 'AUTO', ...machinesTaking(person) },
    orderBy: MIRROR_ORDER,
  } satisfies Prisma.WorkspaceMachineFindManyArgs;
}
export const PRIMARY_AUTO_MACHINE = primaryAutoOf();

export function primaryAutoMachine(db: MachineReader, workspaceId: string, person?: string | null): Promise<WorkspaceMachine | null> {
  const primary = primaryAutoOf(person);
  return db.workspaceMachine.findFirst({ ...primary, where: { workspaceId, ...primary.where } });
}

/** The same primary AUTO selection for set-based SQL, including atomic queue claims. */
export function primaryAutoMachineSql(workspaceId: Prisma.Sql, person?: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`
    SELECT m.* FROM "workspace_machine" m
     WHERE m."workspace_id" = ${workspaceId} AND m."deleted_at" IS NULL AND m."scheduling_mode" = 'AUTO'
       AND ${machineTakesSql('m', person)}
     ORDER BY m."position", m."created_at", m."id"
     LIMIT 1
  `;
}

/** The active machine row of `(workspaceId, runnerId)`, the one a session on that runner is stamped with; never the mirror. */
export async function machineIdFor(db: MachineReader, workspaceId: string | null | undefined, runnerId: string | null | undefined): Promise<string | null> {
  if (!workspaceId || !runnerId) return null;
  const row = await db.workspaceMachine.findFirst({ where: { workspaceId, runnerId, deletedAt: null }, select: { id: true } });
  return row?.id ?? null;
}

/** The mirror columns, in the shape both tables share (`workDir` is NOT NULL on the machine row: '' there is NULL here). */
interface MirrorColumns {
  workDir: string;
  autoCreateWorkDir: boolean;
  autoInitGit: boolean;
  cloneState: string | null;
  cloneError: string | null;
  cloneStartedAt: Date | null;
  cloneFinishedAt: Date | null;
  cloneCredential: string | null;
  workDirExists: boolean | null;
  workDirIsGit: boolean | null;
  workDirProbedAt: Date | null;
  workDirFreeBytes: bigint | null;
  workDirTotalBytes: bigint | null;
}
const MIRROR_KEYS: ReadonlyArray<keyof MirrorColumns> = [
  'workDir', 'autoCreateWorkDir', 'autoInitGit',
  'cloneState', 'cloneError', 'cloneStartedAt', 'cloneFinishedAt', 'cloneCredential',
  'workDirExists', 'workDirIsGit', 'workDirProbedAt', 'workDirFreeBytes', 'workDirTotalBytes',
];

function same(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  return a === b;
}

/** The columns of `want` that `have` does not already hold. */
function changed(have: MirrorColumns, want: MirrorColumns): Partial<MirrorColumns> {
  const out: Partial<MirrorColumns> = {};
  for (const key of MIRROR_KEYS) if (!same(have[key], want[key])) (out as Record<string, unknown>)[key] = want[key];
  return out;
}

/** `changed` as a machine row's write: the git remotes, which only that row keeps, are those of the folder it leaves. */
function changedMachine(have: MirrorColumns, want: MirrorColumns): Prisma.WorkspaceMachineUncheckedUpdateInput {
  const data = changed(have, want);
  return 'workDir' in data ? { ...data, gitRemotes: Prisma.DbNull } : data;
}

function mirrorOf(row: MirrorColumns): MirrorColumns {
  const out = {} as MirrorColumns;
  for (const key of MIRROR_KEYS) (out as unknown as Record<string, unknown>)[key] = row[key];
  return out;
}

interface WorkspaceLegacyRow extends Omit<MirrorColumns, 'workDir'> {
  id: string;
  ownerId: string;
  runnerId: string | null;
  workDir: string | null;
}

/**
 * Bring the workspace's mirror machine in line with its legacy `Workspace` columns, inside the caller's transaction.
 * Answers the mirror machine's id afterwards (null when the workspace has no machine).
 *
 * Locks the `workspace` row (rank 15) and then its active `workspace_machine` rows by id (rank 18), as
 * `common/lock-order.ts` orders them. What it does:
 *   - `runnerId` NULL (a legacy detach): the mirror machine is soft-deleted.
 *   - The mirror machine is on `runnerId`: the columns that differ are written onto it.
 *   - It is on another runner (a legacy rebind, or an N-1 replica's): it is soft-deleted, and `runnerId`'s row takes
 *     its position — the active row already attached there, else a new one. A runner of another account gets no row
 *     (the composite tenant FK would refuse it): the workspace keeps no machine until it is bound to one of its own.
 *   - No machine at all: one is inserted at position 0.
 */
export async function reconcileMachineFromWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<string | null> {
  const [w] = await tx.$queryRaw<WorkspaceLegacyRow[]>`
    SELECT "id", "owner_id" AS "ownerId", "runner_id" AS "runnerId", "work_dir" AS "workDir",
           "auto_create_work_dir" AS "autoCreateWorkDir", "auto_init_git" AS "autoInitGit",
           "clone_state" AS "cloneState", "clone_error" AS "cloneError", "clone_started_at" AS "cloneStartedAt",
           "clone_finished_at" AS "cloneFinishedAt", "clone_credential" AS "cloneCredential",
           "work_dir_exists" AS "workDirExists", "work_dir_is_git" AS "workDirIsGit", "work_dir_probed_at" AS "workDirProbedAt",
           "work_dir_free_bytes" AS "workDirFreeBytes", "work_dir_total_bytes" AS "workDirTotalBytes"
      FROM "workspace" WHERE "id" = ${workspaceId}::uuid
       FOR UPDATE`;
  if (!w) return null;
  const machines = await tx.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "workspace_machine"
     WHERE "workspace_id" = ${workspaceId}::uuid AND "deleted_at" IS NULL
     ORDER BY "id"
       FOR UPDATE`;
  const active = machines.length === 0
    ? []
    : await tx.workspaceMachine.findMany({ where: { id: { in: machines.map((m) => m.id) } }, orderBy: MIRROR_ORDER });
  const mirror = active[0] ?? null;
  const legacy = mirrorOf({ ...w, workDir: w.workDir ?? '' });
  if (w.runnerId === null) {
    if (mirror) await tx.workspaceMachine.update({ where: { id: mirror.id }, data: { deletedAt: new Date() } });
    return active[1]?.id ?? null;
  }
  if (mirror && mirror.runnerId === w.runnerId) {
    const data = changedMachine(mirror, legacy);
    if (Object.keys(data).length > 0) await tx.workspaceMachine.update({ where: { id: mirror.id }, data });
    return mirror.id;
  }
  const position = mirror?.position ?? 0;
  if (mirror) await tx.workspaceMachine.update({ where: { id: mirror.id }, data: { deletedAt: new Date() } });
  const attached = active.find((m) => m.runnerId === w.runnerId);
  if (attached) {
    await tx.workspaceMachine.update({ where: { id: attached.id }, data: { ...changedMachine(attached, legacy), position } });
    return attached.id;
  }
  const ownRunner = await tx.runner.count({ where: { id: w.runnerId, ownerId: w.ownerId } });
  if (ownRunner === 0) return null;
  const made = await tx.workspaceMachine.create({
    data: { workspaceId, runnerId: w.runnerId, ownerId: w.ownerId, position, ...legacy },
    select: { id: true },
  });
  return made.id;
}

/**
 * Copy the workspace's mirror machine onto its legacy `Workspace` columns, inside the caller's transaction, after a
 * write to a machine row. Writes only the columns that differ, and nothing when the workspace has no active machine:
 * re-pointing a workspace whose machine went away with its runner is `repointWorkspace` (§3.2).
 */
export async function mirrorOntoWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  const machine = await mirrorMachine(tx, workspaceId);
  if (!machine) return;
  const current = await tx.workspace.findUnique({
    where: { id: workspaceId },
    select: {
      runnerId: true, workDir: true, autoCreateWorkDir: true, autoInitGit: true,
      cloneState: true, cloneError: true, cloneStartedAt: true, cloneFinishedAt: true, cloneCredential: true,
      workDirExists: true, workDirIsGit: true, workDirProbedAt: true, workDirFreeBytes: true, workDirTotalBytes: true,
    },
  });
  if (!current) return;
  const want = mirrorOf(machine);
  const data: Prisma.WorkspaceUncheckedUpdateManyInput = changed({ ...current, workDir: current.workDir ?? '' }, want);
  if ('workDir' in data) data.workDir = want.workDir === '' ? null : want.workDir;
  if (current.runnerId !== machine.runnerId) data.runnerId = machine.runnerId;
  if (Object.keys(data).length > 0) await tx.workspace.updateMany({ where: { id: workspaceId }, data });
}

/**
 * Point the workspace's legacy columns at its first active machine, or at nothing where none is left: after rows of its
 * pool are gone with a runner (runners/runner-deletion.ts) or with one its person took back (runners/added-runners.service.ts).
 */
export async function repointWorkspace(tx: Prisma.TransactionClient, workspaceId: string): Promise<void> {
  const next = await mirrorMachine(tx, workspaceId);
  await tx.workspace.update({
    where: { id: workspaceId },
    data: {
      runnerId: next?.runnerId ?? null,
      workDir: next?.workDir ?? null,
      autoCreateWorkDir: next?.autoCreateWorkDir ?? false,
      autoInitGit: next?.autoInitGit ?? false,
      cloneState: next?.cloneState ?? null,
      cloneError: next?.cloneError ?? null,
      cloneStartedAt: next?.cloneStartedAt ?? null,
      cloneFinishedAt: next?.cloneFinishedAt ?? null,
      cloneCredential: next?.cloneCredential ?? null,
      workDirExists: next?.workDirExists ?? null,
      workDirIsGit: next?.workDirIsGit ?? null,
      workDirProbedAt: next?.workDirProbedAt ?? null,
      workDirFreeBytes: next?.workDirFreeBytes ?? null,
      workDirTotalBytes: next?.workDirTotalBytes ?? null,
    },
  });
}

/**
 * Of the workspaces in `ids` (a `uuid[]` expression), the live ones whose legacy columns and mirror machine disagree —
 * a write only an N-1 replica makes. As an expression yielding `uuid[]`, so the link heartbeat can carry it in its own
 * statement. The probe columns a probe writes unconditionally (exists, free and total bytes, probed at) are not
 * compared: the statement that carries this writes them to both rows. A workspace bound to another account's runner is
 * never drift: no machine row can be made for it.
 */
export function machineDriftSql(ids: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`ARRAY(
    SELECT dw."id" FROM "workspace" dw
      LEFT JOIN LATERAL (
        SELECT * FROM "workspace_machine" dm
         WHERE dm."workspace_id" = dw."id" AND dm."deleted_at" IS NULL
         ORDER BY dm."position", dm."created_at", dm."id"
         LIMIT 1
      ) m ON true
     WHERE dw."id" = ANY(${ids}) AND dw."deleted_at" IS NULL
       AND CASE
         WHEN dw."runner_id" IS NULL THEN m."id" IS NOT NULL
         WHEN NOT EXISTS (SELECT 1 FROM "runner" dr WHERE dr."id" = dw."runner_id" AND dr."owner_id" = dw."owner_id") THEN false
         ELSE m."id" IS NULL
           OR m."runner_id" IS DISTINCT FROM dw."runner_id"
           OR m."work_dir" IS DISTINCT FROM COALESCE(dw."work_dir", '')
           OR m."auto_create_work_dir" IS DISTINCT FROM dw."auto_create_work_dir"
           OR m."auto_init_git" IS DISTINCT FROM dw."auto_init_git"
           OR m."clone_state" IS DISTINCT FROM dw."clone_state"
           OR m."clone_error" IS DISTINCT FROM dw."clone_error"
           OR m."clone_started_at" IS DISTINCT FROM dw."clone_started_at"
           OR m."clone_finished_at" IS DISTINCT FROM dw."clone_finished_at"
           OR m."clone_credential" IS DISTINCT FROM dw."clone_credential"
           OR m."work_dir_is_git" IS DISTINCT FROM dw."work_dir_is_git"
       END
     ORDER BY dw."id")`;
}

/** `machineDriftSql` on its own, for a writer that cannot carry it in its statement (the HTTPS heartbeat's probes). */
export async function machineDriftAmong(db: Pick<PrismaClient, '$queryRaw'>, ids: readonly string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const [row] = await db.$queryRaw<Array<{ drift: string[] }>>`SELECT ${machineDriftSql(Prisma.sql`${[...ids]}::uuid[]`)} AS "drift"`;
  return row?.drift ?? [];
}

/**
 * Fold each drifted workspace's legacy columns into its machine pool, one transaction per workspace. A failure is
 * logged and left for the next probe, which finds the same drift: it never fails the heartbeat that found it.
 */
export async function reconcileMachineDrift(prisma: PrismaClient, ids: readonly string[]): Promise<void> {
  for (const id of ids) {
    try {
      await withTransactionRetry(prisma, async (tx) => {
        await reconcileMachineFromWorkspace(tx, id);
        await mirrorOntoWorkspace(tx, id);
      }, loggedRetry(logger, 'workspaceMachine.reconcileDrift'));
    } catch (error) {
      logger.warn(`workspace ${id}: machine row not reconciled with its legacy columns: ${(error as { code?: string })?.code ?? (error as Error)?.name}`);
    }
  }
}
