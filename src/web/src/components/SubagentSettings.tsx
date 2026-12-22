import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { meQuery, type Me } from '../lib/queries';
import { providersCountText, subagentTiersQuery } from '../lib/subagentTiers';
import { useToast } from '../lib/toast';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import { Switch } from './ui/Switch';
import { SettingsCard, SettingsRow, SettingsSection } from './settings/SettingsBlocks';

/**
 * The Agent settings' SubAgents group (docs/subagent-design.md §7, board docs/mocks/subagent/05.png, and its
 * Workflows row from board docs/mocks/subagent-workflow part 5). The switches are the Agent's, saved with the
 * form; Providers is the account's block list, saved as it is changed. Concurrency is governed by the runner's
 * shared Max Concurrent limit. Optimize For is the account's, on Settings → General (board
 * docs/mocks/routing-mode-account). Workflows follows SubAgents: every call of a workflow is a SubAgent, so with
 * SubAgents off it reads off and cannot be turned on.
 */
export function SubagentSettings({
  enabled,
  onEnabledChange,
  workflowsEnabled,
  onWorkflowsEnabledChange,
}: {
  enabled: boolean;
  onEnabledChange: (value: boolean) => void;
  workflowsEnabled: boolean;
  onWorkflowsEnabledChange: (value: boolean) => void;
}) {
  const [editing, setEditing] = useState(false);
  const me = useQuery(meQuery());
  const tiers = useQuery(subagentTiersQuery());
  const blocked = me.data?.preferences?.subagentBlockedProviders ?? [];
  const providers = tiers.data?.providers ?? [];
  return (
    <SettingsSection title="SubAgents" className="workspace-section-subagents">
      <SettingsCard>
        <SettingsRow
          title="SubAgents"
          description="Let this agent hand work to other providers in the same folder."
          control={<Switch checked={enabled} onCheckedChange={onEnabledChange} aria-label="SubAgents" />}
        />
        <div className="subagents-nested" data-off={!enabled || undefined}>
          <SettingsRow
            title="Workflows"
            description={enabled ? 'Let this agent run a script that starts many SubAgents and wakes it once.' : 'Needs SubAgents.'}
            control={
              <Switch
                checked={enabled && workflowsEnabled}
                disabled={!enabled}
                onCheckedChange={onWorkflowsEnabledChange}
                aria-label="Workflows"
              />
            }
          />
        </div>
        <SettingsRow
          title="Providers"
          description={`${tiers.isSuccess ? `${providersCountText(providers, blocked)} enabled providers` : 'All enabled providers'}. Block one to keep SubAgents off it. Applies account-wide.`}
          control={<Button onClick={() => setEditing(true)} disabled={!tiers.isSuccess}>Edit</Button>}
        />
      </SettingsCard>
      {editing && (
        <BlockedProviders
          providers={providers}
          blocked={blocked}
          onClose={() => setEditing(false)}
        />
      )}
    </SettingsSection>
  );
}

/** The account's SubAgents block list: every provider with a switch, on where SubAgents may use it. */
export function BlockedProviders({
  providers,
  blocked,
  onClose,
}: {
  providers: readonly { slug: string; label: string }[];
  blocked: readonly string[];
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const toast = useToast();
  const save = useMutation({
    mutationFn: (next: string[]) =>
      api<Me>('/users/me/preferences', { method: 'PATCH', body: { subagentBlockedProviders: next } }),
    onSuccess: (me) => qc.setQueryData(meQuery().queryKey, me),
    onError: (error: Error) => toast.error(error.message),
  });
  return (
    <Dialog
      open
      onClose={onClose}
      title="SubAgent providers"
      description="SubAgents of every Agent on your account are routed only onto the providers switched on here."
      width={440}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <div className="subagents-providers-list">
        {providers.map((provider) => (
          <label key={provider.slug}>
            <span>
              {provider.label}
              {provider.label !== provider.slug && <small>{provider.slug}</small>}
            </span>
            <Switch
              aria-label={provider.label}
              checked={!blocked.includes(provider.slug)}
              disabled={save.isPending}
              onCheckedChange={(on) =>
                save.mutate(on ? blocked.filter((slug) => slug !== provider.slug) : [...blocked, provider.slug])}
            />
          </label>
        ))}
      </div>
    </Dialog>
  );
}
