import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, ApiError } from '../api';
import type { MachineAttachment } from '../components/settings/WorkspaceMachinesPanel';

interface ComposerWorkspace {
  id: string;
  runnerId?: string | null;
  runner?: { teamShared?: boolean } | null;
  source?: string;
  machines?: MachineAttachment[];
  recommendedMachineId?: string | null;
}

export function hasNoWorkspaceMachine(workspace?: ComposerWorkspace | null) {
  return workspace?.source === 'GITHUB' && workspace.machines?.length === 0;
}

export function workspaceUsesRunner(workspace: ComposerWorkspace, runnerId: string) {
  return workspace.runnerId === runnerId || !!workspace.machines?.some(m => m.runnerId === runnerId);
}

export function recommendedRunnerId(workspace?: ComposerWorkspace | null) {
  const machines = workspace?.machines;
  return machines?.find(m => m.id === workspace?.recommendedMachineId)?.runnerId
    ?? machines?.[0]?.runnerId ?? workspace?.runnerId;
}

interface MachineReason {
  machineId: string;
  reason: string;
}

/** The automatic pick's slots when every one is taken and the session would wait for one (`full` on the preview). */
export interface SlotUse {
  busy: number;
  waiting: number;
  total: number;
}

interface PlacementPreview {
  teamShared?: boolean;
  canEnsureOwnMachine?: boolean;
  runnerId?: string | null;
  machineId: string | null;
  machines: MachineReason[];
  full?: SlotUse | null;
}

/** The preview describes Auto. Only the owner's override pins a session, even when both name the same machine. */
export function useComposerMachine(workspace: ComposerWorkspace | undefined, request: {
  engine?: string; provider?: string; model?: string;
}) {
  const machines = workspace?.machines ?? [];
  const [pick, setPick] = useState<{ workspaceId: string; machineId: string } | null>(null);
  const override = machines.length > 1 && pick?.workspaceId === workspace?.id
    ? machines.find(m => m.id === pick?.machineId) : undefined;
  if (pick && !override) setPick(null);

  const { engine, provider, model } = request;
  const preview = useQuery({
    queryKey: ['resolve-machine', workspace?.id, workspace?.recommendedMachineId, engine, provider, model],
    meta: { entities: ['workspace', 'checkout'] },
    enabled: machines.length > 1 || (machines.length === 1 && !!(engine || provider || model))
      || !!workspace?.runner?.teamShared || machines.some((machine) => machine.runner.teamShared),
    queryFn: ({ signal }) => api<PlacementPreview>(`/workspaces/${workspace!.id}/resolve-machine`, {
      method: 'POST', body: { engine, provider, model }, signal,
    }),
    refetchInterval: 60_000,
    retry: false,
  });
  const refusal = preview.error instanceof ApiError && [400, 409].includes(preview.error.status) ? preview.error : null;
  const reasons = refusal ? (refusal.body?.machines as MachineReason[] | undefined) : preview.data?.machines;
  const recommendedId = preview.data ? preview.data.machineId : workspace?.recommendedMachineId;
  const recommended = refusal ? undefined : machines.find(m => m.id === recommendedId);
  const full = recommended && !refusal ? preview.data?.full ?? null : null;
  const suggestedRunner = (recommended ?? machines[0])?.runner ?? workspace?.runner;
  return {
    machines, override, recommended, refusal, reasons, full,
    teamMachine: override ? override.runner : {
      teamShared: preview.data?.teamShared ?? suggestedRunner?.teamShared,
      canEnsureOwnMachine: preview.data?.canEnsureOwnMachine,
    },
    runnerId: override?.runnerId ?? preview.data?.runnerId ?? recommended?.runnerId ?? machines[0]?.runnerId ?? workspace?.runnerId,
    choose: (machineId: string | null) => setPick(machineId && workspace ? { workspaceId: workspace.id, machineId } : null),
  };
}
