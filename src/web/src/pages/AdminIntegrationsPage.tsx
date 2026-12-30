import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId } from 'react';
import type { FeishuAdminSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow } from '../components/settings';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';

/** `GET` and `PUT /admin/integrations/feishu` (docs/feishu-bot-design.md §4.1). */
export const feishuAdminQuery = () =>
  queryOptions({
    queryKey: ['admin', 'integrations', 'feishu'] as const,
    queryFn: () => api<FeishuAdminSettings>('/admin/integrations/feishu'),
  });

export const ALLOW_FEISHU_LABEL = englishTranslator.t('admin.feishuAllowLabel');
export const ALLOW_FEISHU_HINT = englishTranslator.t('admin.feishuAllowHint');

/** "3 apps connected, 2 of them on". */
export function connectedAppsText(
  { connectedApps, enabledApps }: FeishuAdminSettings,
  t: Translator['t'] = englishTranslator.t,
): string {
  if (connectedApps === 0) return t('admin.feishuNoConnectedApps');
  if (enabledApps === connectedApps) return t('admin.feishuConnectedAllOn', { count: connectedApps });
  return t('admin.feishuConnectedSomeOn', { count: connectedApps, enabled: String(enabledApps) });
}

/**
 * Admin → Integrations (docs/feishu-bot-design.md §4.1): Feishu bots' one switch, on by default, and how many apps
 * accounts have connected — each a connection from every replica, which is what an operator watches. Saved the
 * moment it is switched.
 */
export function AdminIntegrationsPage() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const settings = useQuery(feishuAdminQuery());
  const switchId = useId();
  const save = useMutation({
    mutationFn: (allowed: boolean) => api<FeishuAdminSettings>('/admin/integrations/feishu', { method: 'PUT', body: { allowed } }),
    onSuccess: (saved) => {
      qc.setQueryData(feishuAdminQuery().queryKey, saved);
      message.success(saved.allowed ? t('admin.feishuAllowedToast') : t('admin.feishuOffToast'));
    },
    onError: (e: Error) => message.error(t('admin.couldNotChangeSetting'), e.message),
  });

  return (
    <div className="settings-page">
      <SettingsHeader title={t('admin.navFeishuBots')} description={t('admin.feishuDesc')} />
      {settings.isPending ? (
        <Spinner />
      ) : settings.isError ? (
        <p className="admin-signin-error" role="alert">
          {t('admin.feishuLoadError', { error: settings.error.message })}
        </p>
      ) : (
        <SettingsCard>
          <SettingsRow
            title={<span id={switchId}>{t('admin.feishuAllowLabel')}</span>}
            description={t('admin.feishuAllowHint')}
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
