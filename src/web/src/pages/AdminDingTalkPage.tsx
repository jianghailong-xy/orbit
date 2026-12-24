import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import type { DingTalkAdminSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow } from '../components/settings';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { englishTranslator, useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';
import { connectedAppsText } from './AdminIntegrationsPage';

/** `GET` and `PUT /admin/integrations/dingtalk`. */
export const dingtalkAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'integrations', 'dingtalk'] as const,
    queryFn: () => api<DingTalkAdminSettings>('/admin/integrations/dingtalk'),
  });

export const ALLOW_DINGTALK_LABEL = englishTranslator.t('admin.dingtalkAllowLabel');
export const ALLOW_DINGTALK_HINT = englishTranslator.t('admin.dingtalkAllowHint');

/** Admin → Integrations → DingTalk bots: the one switch, off by default, and how many apps accounts have connected. */
export function AdminDingTalkPage() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const settings = useQuery(dingtalkAdminQuery());
  const switchId = useId();
  const save = useMutation({
    mutationFn: (allowed: boolean) => api<DingTalkAdminSettings>('/admin/integrations/dingtalk', { method: 'PUT', body: { allowed } }),
    onSuccess: (saved) => {
      qc.setQueryData(dingtalkAdminQuery().queryKey, saved);
      message.success(saved.allowed ? t('admin.dingtalkAllowedToast') : t('admin.dingtalkOffToast'));
    },
    onError: (e: Error) => message.error(t('admin.couldNotChangeSetting'), e.message),
  });

  return (
    <div className="settings-page">
      <SettingsHeader title={t('admin.navDingTalkBots')} description={t('admin.dingtalkDesc')} />
      {settings.isPending ? (
        <Spinner />
      ) : settings.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.feishuLoadError', { error: settings.error.message })}
        </p>
      ) : (
        <SettingsCard>
          <SettingsRow
            title={<span id={switchId}>{t('admin.dingtalkAllowLabel')}</span>}
            description={t('admin.dingtalkAllowHint')}
            control={
              <Switch
                aria-labelledby={switchId}
                checked={settings.data.allowed}
                loading={save.isPending}
                onCheckedChange={(allowed) => save.mutate(allowed)}
              />
            }
          />
          <SettingsRow title={t('admin.feishuConnectedAppsTitle')} description={connectedAppsText(settings.data, t)} />
        </SettingsCard>
      )}
    </div>
  );
}
