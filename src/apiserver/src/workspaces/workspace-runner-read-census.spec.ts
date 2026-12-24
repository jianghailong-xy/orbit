import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

const SRC = path.resolve(__dirname, '../../src');

// Exact source expressions and occurrence counts, not whole-file exemptions. A moved or deleted
// exception must be reviewed too. This is a syntactic guard, not general TypeScript data-flow analysis.
const ALLOWED: Readonly<Record<string, [count: number, reason: string]>> = {
  "projects/projects.service.ts: if (workspace?.enabled && (multiMachineReads() ? await primaryAutoMachine(this.prisma, landing!, personOf(project)) : workspace.runnerId)) return;": [1, "Flag-off coordinator availability preserves the single-machine rollout contract."],
  "projects/projects.service.ts: : workspace.runnerId);": [1, "Flag-off coordinator availability preserves the single-machine rollout contract."],
  "realtime/realtime.service.ts: : s.workspace?.workDir;": [1, "Flag-off merge delivery uses the old single-machine checkout."],
  "runner-api/runner-agents.controller.ts: workDir: workspace.workDir,": [1, "Legacy agent wire projection alongside the machine list, not a placement decision."],
  "runner-api/runner-agents.controller.ts: runnerId: workspace.runnerId,": [1, "Legacy agent wire projection alongside the machine list, not a placement decision."],
  "runner-api/runner-api.controller.ts: : legacyWorkspace?.workDir;": [1, "Flag-off local resume uses the original single-machine directory."],
  "runner-api/runner-delete-approval.ts: return { agentId: workspace.id, name: workspace.name, workDir: workspace.workDir, runner: workspace.runner };": [1, "Snapshot of the mirror directory in the legacy runner-deletion approval payload."],
  "runner-api/runner-subagents.controller.ts: if (!machine && (workspace.runnerId !== original.targetRunnerId || !workspace.runner)) {": [1, "Historical subagent with no pinned machine id falls back to its original single-machine checkout."],
  "runner-api/runner-subagents.controller.ts: workspace: { id: workspace.id, name: workspace.name, runnerId: original.targetRunnerId, workDir: machine?.workDir ?? workspace.workDir, inPlace, machineId: machine?.id },": [1, "Historical subagent with no pinned machine id falls back to its original single-machine checkout."],
  "runner-api/runner-subagents.controller.ts: where: { ...runnersIn(session.ownerId), id: { in: [session.assignedRunnerId!, pick.workspace.runnerId] } },": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/runner-subagents.controller.ts: targetRunnerId: pick.workspace.runnerId,": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/runner-subagents.controller.ts: this.realtime?.markRunnerChanged(pick.workspace.runnerId);": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/runner-subagents.controller.ts: workDir: built.workDir ?? workspace?.workDir ?? null,": [1, "Historical subagent with no pinned machine id falls back to its original single-machine checkout."],
  "runner-api/runner-workspace-approval.ts: workDir: workspace.workDir,": [1, "Snapshot of the mirror directory in the legacy workspace approval payload."],
  "runner-api/subagent-remote.ts: const [agent, runner, health] = await Promise.all([reads.workspace(ws.id), reads.runner(ws.runnerId, args.requestedById), reads.health()]);": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/subagent-remote.ts: runnerId: ws.runnerId,": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/subagent-remote.ts: workspaceId: ws.id, runnerId: ws.runnerId, machineId: ws.machineId, parentSessionId: args.sessionId, facts,": [1, "Resolved subagent target, not a Workspace row."],
  "runner-api/workspace-providers.ts: const runnerId = multiMachineReads() ? (await primaryAutoMachine(db, workspace.id))?.runnerId : workspace.runnerId;": [1, "Flag-off provider list follows the single-machine delegate target."],
  "runners/claude-account-swap.ts: SQL w.runner_id": [1, "Legacy unassigned sessions bound by the workspace before machine placement."],
  "runners/runner-deletion.ts: SQL w.runner_id": [1, "Runner deletion reconciles mirror rows still referencing the runner before deleting it."],
  "sessions/new-workspace.ts: throw new BadRequestException(`newWorkspace.workDir must be a path of 1 to ${MAX_NEW_WORKSPACE_DIR} characters`);": [1, "Validation label for a creation DTO, not a stored Workspace read."],
  "sessions/sessions.service.ts: where: { runnerId: newWorkspace.runnerId }, select: { initialProvider: true },": [1, "New workspace creation input, not a stored Workspace row."],
  "sessions/sessions.service.ts: if (managed) newWorkspaceProvider = managed.initialProvider ?? await managedFirstSessionKey(this.prisma, ownerId, newWorkspace.runnerId) ?? undefined;": [1, "New workspace creation input, not a stored Workspace row."],
  "sessions/sessions.service.ts: ? await newWorkspaceTrialSeed(this.prisma, ownerId, newWorkspace.runnerId)": [1, "New workspace creation input, not a stored Workspace row."],
  "sessions/sessions.service.ts: (dto.assignedRunnerId != null && dto.assignedRunnerId !== workspace.runnerId));": [1, "Flag-off session routing when no explicit machine or fork selects the attachment."],
  "sessions/sessions.service.ts: const legacyRunnerId = selectMachine ? undefined : dto.assignedRunnerId ?? workspace?.runnerId;": [1, "Flag-off session routing when no explicit machine or fork selects the attachment."],
  "tasks/task-route-decision.ts: const env = await routeEnvironment(reads, task, workspace.id, workspace.runnerId, workspace.machine);": [2, "Resolved task placement output, not a Workspace row."],
  "tasks/task-route-decision.ts: runnerId: workspace.runnerId,": [2, "Resolved task placement output, not a Workspace row."],
  "tasks/task-workspace-machine.ts: return multiMachineReads() ? workspace?.machines?.[0]?.runnerId ?? null : workspace?.runnerId ?? null;": [1, "Flag-off task binding and SQL readiness retain the original single-machine route."],
  "tasks/task-workspace-machine.ts: SQL a.runner_id": [1, "Flag-off task binding and SQL readiness retain the original single-machine route."],
  "tasks/tasks.service.ts: : multiMachineReads() && workspace.runnerId ? { assignedRunnerId: workspace.runnerId } : {}),": [2, "Resolved run placement, not a Workspace row."],
  "tasks/tasks.service.ts: if (auto?.budgetRunnerId && auto.budgetRunnerId !== runWorkspace.runnerId) {": [1, "Resolved run placement, not a Workspace row."],
  "tasks/tasks.service.ts: runnerId: runWorkspace.runnerId,": [2, "Resolved run placement, not a Workspace row."],
  "tasks/tasks.service.ts: if (!workspace?.runnerId) return null;": [1, "Flag-off account hold uses the legacy task binding."],
  "tasks/tasks.service.ts: const route = await planTaskRunRoute(reads, task, { id: task.assigneeId!, runnerId: workspace.runnerId },": [1, "Flag-off account hold uses the legacy task binding."],
  "wiki/wiki-maintenance-probe.ts: const where = { dir: readiness.workspace?.workDir ?? null, runner: readiness.runner?.name ?? null };": [1, "Readiness output already carries the primary AUTO directory."],
  "wiki-worker/wiki-maintain-job.ts: this.repoWhere = { dir: readiness.workspace?.workDir ?? null, runner: readiness.runner?.name ?? null };": [1, "Readiness output already carries the primary AUTO directory."],
  "workspaces/trial-default.ts: const runner = owner.runners.find((row) => row.id === workspace.runnerId);": [1, "Trial seed projection from the selected runner, not a Workspace row."],
  "workspaces/trial-default.ts: const onRunner = owner.runners.find((row) => row.id === workspace.runnerId);": [1, "Trial seed projection from the selected runner, not a Workspace row."],
  "workspaces/workspace-machine.ts: SQL dw.runner_id": [3, "Drift detection and reconciliation compare the directory and runner in both mirror tables."],
  "workspaces/workspace-machine.ts: SQL dw.work_dir": [1, "Drift detection and reconciliation compare the directory and runner in both mirror tables."],
  "workspaces/workspaces.service.ts: if (workspace.workDir && workspace.runnerId) this.realtime?.markRunnerChanged(workspace.runnerId);": [3, "Workspace creation or mirror mutation invalidates the old and new runner views."],
  "workspaces/workspaces.service.ts: if (!workspace.runnerId) throw new BadRequestException('pick a workspace bound to a runner, or pass assignedRunnerId');": [1, "Flag-off placement preview must agree with flag-off session creation."],
  "workspaces/workspaces.service.ts: const start = await resolveSessionMachineStart(this.prisma, deps, input, workspace.runnerId);": [1, "Flag-off placement preview must agree with flag-off session creation."],
  "workspaces/workspaces.service.ts: const runnerId = multiMachineReads() ? machine?.runnerId : workspace.runnerId;": [1, "Flag-off repository cleanup uses the matching legacy runner and health snapshot."],
  "workspaces/workspaces.service.ts: if (workspace.workDir !== current.workDir || workspace.runnerId !== current.runnerId) {": [2, "Workspace creation or mirror mutation invalidates the old and new runner views."],
  "workspaces/workspaces.service.ts: this.realtime?.markRunnerChanged([current.runnerId, workspace.runnerId].filter((runner): runner is string => !!runner));": [1, "Workspace creation or mirror mutation invalidates the old and new runner views."],
  "sessions/sessions.service.ts: ? (await this.prisma.workspace.findFirst({ where: { id: workspaceId, ownerId }, select: { runnerId: true } }))?.runnerId ?? null": [1, "When the caller has no selected machine, the legacy seed reads the old single-runner binding."],
  "workspaces/trial-default.ts: const runner = machine ? Prisma.sql`${machine.runnerId}::uuid` : Prisma.sql`w.runner_id`;": [1, "When the caller has no selected machine, the legacy seed reads the old single-runner binding."],
  "workspaces/workspace-provider.ts: const runner = machine ? Prisma.sql`${machine.runnerId}::uuid` : Prisma.sql`w.runner_id`;": [1, "When the caller has no selected machine, the legacy seed reads the old single-runner binding."],
};

const PROPERTY = /\b(?:\w*workspace|ws)!?\s*(?:(?:\?\.|\.)\s*(?:runnerId|workDir)\b|(?:\?\.)?\s*\[\s*['"](?:runnerId|workDir)['"]\s*\])/gi;
const INLINE_QUERY = /\bworkspace\.find(?:Unique|First)(?:OrThrow)?\([^\n]*?\)\)?\s*(?:\?\.|\.)\s*(?:runnerId|workDir)\b/g;
const MIRROR_SQL_FRAGMENT = /\bPrisma\.sql`w\.(?:runner_id|work_dir)`/g;
const DESTRUCTURED = /\b(?:const|let)\s*\{[^{}]*\b(?:runnerId|workDir)\b[^{}]*\}\s*=\s*(?:[\w?.]+\.)?(?:\w*workspace|ws)\b/gi;

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== 'test-support') yield* sources(file);
    } else if (/\.ts$/.test(entry.name) && !/\.(spec|test|it|e2e|d)\.ts$/.test(entry.name)) {
      yield file;
    }
  }
}

function reads(source: string): string[] {
  const code = source.replace(/\/\*[\s\S]*?\*\/|^\s*\/\/[^\n]*/gm, '');
  const sites = [PROPERTY, DESTRUCTURED, INLINE_QUERY, MIRROR_SQL_FRAGMENT].flatMap(pattern => [...code.matchAll(pattern)])
    .map(match => code.slice(code.lastIndexOf('\n', match.index - 1) + 1,
      code.indexOf('\n', match.index + match[0].length) < 0 ? code.length : code.indexOf('\n', match.index + match[0].length))
      .trim().replace(/\s+/g, ' '));
  // Qualified SQL reads where the alias is declared against the legacy table in that template.
  for (const [sql] of code.matchAll(/`(?:\$\{[^}]*\}|[^`])*`/g)) {
    const aliases = new Set([...sql.matchAll(/\b(?:FROM|JOIN|UPDATE)\s+"?workspace"?(?![\w"])(?:\s+(?:AS\s+)?("?[a-z_]\w*"?))?/gi)]
      .map(match => match[1]?.replace(/"/g, '') ?? 'workspace'));
    for (const alias of aliases) {
      const columns = new RegExp(`\\b${alias}"?\\s*\\.\\s*"?(runner_id|work_dir)\\b"?`, 'gi');
      for (const column of sql.matchAll(columns)) sites.push(`SQL ${alias}.${column[1].toLowerCase()}`);
    }
  }
  return sites;
}

test('the census finds direct, bracket, destructured and qualified SQL reads', () => {
  assert.deepEqual(reads([
    'const runner = session.workspace?.runnerId;',
    'const root = workspace["workDir"];',
    'const { runnerId: target } = workspace;',
    'const run = await db.$queryRaw`SELECT "w"."runner_id" FROM "workspace" AS "w"`;',
    'const machineDir = workspace.machines[0]?.workDir;',
    '// workspace.workDir is not a read in a comment.',
  ].join('\n')), [
    'const runner = session.workspace?.runnerId;',
    'const root = workspace["workDir"];',
    'const { runnerId: target } = workspace;',
    'SQL w.runner_id',
  ]);
});

test('legacy workspace runner and work directory reads match the documented census', () => {
  const actual: Record<string, number> = {};
  for (const file of sources(SRC)) {
    const source = readFileSync(file, 'utf8');
    for (const read of reads(source)) {
      const key = `${path.relative(SRC, file)}: ${read}`;
      actual[key] = (actual[key] ?? 0) + 1;
    }
  }
  assert.deepEqual(actual, Object.fromEntries(Object.entries(ALLOWED).map(([key, [count]]) => [key, count])));
});
