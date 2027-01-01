import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import type { ComponentProps } from 'react';
import { api } from '../api';
import { startHistoryImport } from '../lib/claudeHistoryImport';
import { encodeId } from '../lib/idCodec';
import { workspaceCreateBody, type PickedFolder } from '../lib/machineSetup';
import { useToast } from '../lib/toast';
import { useRefreshSessionLists } from '../lib/useControlPlane';
import { MachineSetupCard, type HistoryChoice } from './MachineSetupCard';

export function CreateWorkspaceCard({
  onCreated,
  ...props
}: Pick<ComponentProps<typeof MachineSetupCard>,
  'runner' | 'runners' | 'managed' | 'preferGithub' | 'onCancel'> & { onCreated?: (workspaceId: string) => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const message = useToast();
  const refreshSessionLists = useRefreshSessionLists();
  const createMut = useMutation({
    mutationFn: ({ folder, name, runnerIds }: { runnerIds: string[]; folder: PickedFolder; name: string; history: HistoryChoice | null }) =>
      api<{ id: string }>('/workspaces', {
        method: 'POST',
        body: workspaceCreateBody(folder, name, runnerIds),
      }),
    onSuccess: async (made, { history }) => {
      if (history) void startHistoryImport(made.id, history.history, history.mode, message, refreshSessionLists);
      await qc.invalidateQueries({ queryKey: ['workspaces'] });
      if (onCreated) onCreated(made.id);
      else navigate(`/workspaces/${encodeId(made.id)}`);
    },
  });

  return (
    <MachineSetupCard key={props.runner.id} {...props} headless
      onCreate={(folder, name, history, runnerIds) => createMut.mutate({ folder, name, history, runnerIds })}
      creating={createMut.isPending}
      createError={createMut.error?.message ?? null}
    />
  );
}
