import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import type { DingTalkAdminSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow } from '../components/settings';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { useToast } from '../lib/toast';
import { connectedAppsText } from './AdminIntegrationsPage';

/** `GET` and `PUT /admin/integrations/dingtalk`. */
export const dingtalkAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'integrations', 'dingtalk'] as const,
    queryFn: () => api<DingTalkAdminSettings>('/admin/integrations/dingtalk'),
  });

export const ALLOW_DINGTALK_LABEL = 'Allow accounts to connect DingTalk bots';
export const ALLOW_DINGTALK_HINT =
  'Off by default. Each account connects a DingTalk app of its own, and one apiserver holds one connection to DingTalk for every '
  + 'app that is switched on. Turning this off disconnects them all; the apps stay saved.';

/** Admin → Integrations → DingTalk bots: the one switch, off by default, and how many apps accounts have connected. */
export function AdminDingTalkPage() {
  const message = useToast();
  const qc = useQueryClient();
  const settings = useQuery(dingtalkAdminQuery());
  const switchId = useId();
  const save = useMutation({
    mutationFn: (allowed: boolean) => api<DingTalkAdminSettings>('/admin/integrations/dingtalk', { method: 'PUT', body: { allowed } }),
    onSuccess: (saved) => {
      qc.setQueryData(dingtalkAdminQuery().queryKey, saved);
      message.success(saved.allowed ? 'DingTalk bots allowed' : 'DingTalk bots turned off');
    },
    onError: (e: Error) => message.error("Couldn't change the setting", e.message),
  });

  return (
    <div className="settings-page">
      <SettingsHeader title="DingTalk bots" description="Lets each account connect a DingTalk app of its own." />
      {settings.isPending ? (
        <Spinner />
      ) : settings.isError ? (
        <p className="admin-signin-error" role="alert">
          Couldn’t load the integrations: {settings.error.message}
        </p>
      ) : (
        <SettingsCard>
          <SettingsRow
            title={<span id={switchId}>{ALLOW_DINGTALK_LABEL}</span>}
            description={ALLOW_DINGTALK_HINT}
            control={
              <Switch
                aria-labelledby={switchId}
                checked={settings.data.allowed}
                loading={save.isPending}
                onCheckedChange={(allowed) => save.mutate(allowed)}
              />
            }
          />
          <SettingsRow title="Connected apps" description={connectedAppsText(settings.data)} />
        </SettingsCard>
      )}
    </div>
  );
}
