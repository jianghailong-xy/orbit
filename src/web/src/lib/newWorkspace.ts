import { isManagedRunner, machineDraftPath, machineName } from './machineSetup';
import { managedFirst, managedRowOf, type ManagedRunner } from './managedRunner';
import { workspaceRunnerId, type OrderableWorkspace } from './workspaceOrder';

/**
 * New workspace from the sidebar's Workspaces group `+`, mirroring macOS's `NewWorkspaceButton`
 * and `NewWorkspaceCopy`: every machine of the account in runner order (Orbit Cloud first), with
 * its online/Cloud state and workspace count.
 */
export const NEW_WORKSPACE = 'New workspace';
export const NEW_WORKSPACE_ON = 'New workspace on';

export interface NewWorkspaceMachine {
  id: string;
  name: string;
  online: boolean;
  cloud: boolean;
  workspaces: number;
  detail: string;
}

/** What a machine in the `+` menu holds, and whether it is reachable. */
export function newWorkspaceMachineDetail(
  workspaces: number,
  online: boolean,
  managedLabel?: string | null,
): string {
  const held = workspaces === 0 ? 'No workspaces yet' : workspaces === 1 ? '1 workspace' : `${workspaces} workspaces`;
  if (managedLabel) return `${managedLabel} · ${held}`;
  return online ? held : `Offline · ${held}`;
}

/** The `+` menu's machines, Orbit Cloud first, then runner order. */
export function newWorkspaceMachines<
  R extends { id: string; name?: string; displayName?: string | null; online?: boolean; managed?: boolean },
>(
  runners: readonly R[],
  workspaces: readonly OrderableWorkspace[],
  managed?: ManagedRunner | null,
  managedRunnerId?: string | null,
): NewWorkspaceMachine[] {
  const counts = new Map<string, number>();
  for (const workspace of workspaces) {
    const runnerId = workspaceRunnerId(workspace);
    if (runnerId) counts.set(runnerId, (counts.get(runnerId) ?? 0) + 1);
  }
  return managedFirst([...runners], managedRunnerId ?? null).map((runner) => {
    const cloud = isManagedRunner(runner, managedRunnerId);
    const managedRow = managedRowOf(managed ?? null, runner.id);
    const online = managedRow ? managedRow.tone === 'ready' : runner.online === true;
    const held = counts.get(runner.id) ?? 0;
    const managedLabel = managedRow && managedRow.tone !== 'ready' ? managedRow.label : null;
    return {
      id: runner.id,
      name: machineName(runner, managedRunnerId),
      online,
      cloud,
      workspaces: held,
      detail: newWorkspaceMachineDetail(held, online, managedLabel),
    };
  });
}

/** Where the Workspaces group's `+` opens a machine: its new session page, carrying `?add=1` when
 *  the machine already holds a workspace so the console keeps the setup card open instead of moving
 *  on to the first workspace (mirroring macOS `AppModel.openNewWorkspace`). */
export const machineNewWorkspacePath = (runnerId: string, hasWorkspaces: boolean): string =>
  hasWorkspaces ? `${machineDraftPath(runnerId)}?add=1` : machineDraftPath(runnerId);
