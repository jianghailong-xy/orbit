import { Prisma } from '@prisma/client';
import { machineTakesSql } from '../runners/added-runner';
import { multiMachineReads, primaryAutoMachineSql } from '../workspaces/workspace-machine';

/**
 * The rollout switch is read when building the query, as it is at session creation. `person` is whom the task is for:
 * another member's own runner that is not open to the team is no machine for it (docs/team-design.md §6.1).
 */
export function taskMachineExistsSql(workspaceId: string, person: string, cloneReady = false): string {
  if (!multiMachineReads()) {
    const ready = cloneReady ? " AND (a.clone_state IS NULL OR a.clone_state = 'READY')" : '';
    return `EXISTS (SELECT 1 FROM workspace a WHERE a.id = ${workspaceId} AND a.runner_id IS NOT NULL${ready})`;
  }
  return `EXISTS (SELECT 1 FROM workspace_machine wm WHERE wm.workspace_id = ${workspaceId}
    AND wm.deleted_at IS NULL AND wm.scheduling_mode = 'AUTO' AND ${machineTakesSql('wm', Prisma.raw(person)).sql}
    ${cloneReady ? "AND (wm.clone_state IS NULL OR wm.clone_state = 'READY')" : ''})`;
}

/** When the caller already joined the workspace, its legacy binding is on that row. */
export function taskWorkspaceHasMachineSql(alias: string, person: string): string {
  return multiMachineReads() ? taskMachineExistsSql(`${alias}.id`, person) : `${alias}.runner_id IS NOT NULL`;
}

/** The first AUTO runner for discovery and diagnostics. Dispatch evaluates the whole pool. */
export function taskMachineJoinSql(workspaceId: Prisma.Sql, person: Prisma.Sql): Prisma.Sql {
  return multiMachineReads()
    ? Prisma.sql`JOIN LATERAL (${primaryAutoMachineSql(workspaceId, person)}) m ON true`
    : Prisma.sql`JOIN workspace m ON m.id = ${workspaceId}`;
}

const firstAuto = {
  where: { deletedAt: null, schedulingMode: 'AUTO' },
  orderBy: [{ position: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }], take: 1,
} satisfies Prisma.WorkspaceMachineFindManyArgs;

export function taskBindingSelect(frozen = false) {
  const pool = multiMachineReads();
  return {
    runnerId: !pool,
    machines: (pool || frozen) && {
      ...firstAuto, take: frozen ? undefined : 1, select: { id: true, runnerId: true },
    },
  } satisfies Prisma.WorkspaceSelect;
}

export function taskBindingRunner(workspace: {
  runnerId?: string | null; machines?: { runnerId: string }[];
} | null | undefined): string | null {
  return multiMachineReads() ? workspace?.machines?.[0]?.runnerId ?? null : workspace?.runnerId ?? null;
}

const listRunner = { select: { id: true, name: true, displayName: true, maxConcurrent: true } } as const;

/** Keep the list's existing single-runner wire shape, using the first AUTO machine for display. */
export function taskListAssigneeSelect() {
  const pool = multiMachineReads();
  return {
    id: true, name: true, model: true, runnerId: !pool, runner: !pool && listRunner,
    machines: { ...firstAuto, take: pool ? 1 : 0, select: { runner: listRunner } },
  } satisfies Prisma.WorkspaceSelect;
}

type ListRunner = Prisma.RunnerGetPayload<typeof listRunner>;

export function withTaskListRunner<T extends { id: string; assignee?: { id: string; machines?: { runner: ListRunner }[] } | null }>(task: T): T {
  if (!task.assignee?.machines) return task;
  const { machines, ...assignee } = task.assignee;
  if (!multiMachineReads()) return { ...task, assignee };
  const runner = machines[0]?.runner ?? null;
  return { ...task, assignee: { ...assignee, runner, runnerId: runner?.id ?? null } };
}
