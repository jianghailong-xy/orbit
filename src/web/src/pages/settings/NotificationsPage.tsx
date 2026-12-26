import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { endWebPushOffer } from '../../components/WebPushOffer';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../../components/settings';
import { Switch } from '../../components/ui/Switch';
import { useLocale } from '../../lib/locale';
import { disableWebPush, enableWebPush, getWebPushConfig, getWebPushState, type WebPushState } from '../../lib/webPush';
import { usePreferences } from './preferences';
import { PERSONAL_SETTINGS as S } from './settingsIndex';

/**
 * This browser's own notifications (docs/web-push-design.md, board docs/mocks/web-push): one switch that subscribes
 * this browser to Web Push and registers it as one more of your devices, or drops it.
 */
function ThisBrowserCard({ publicKey }: { publicKey: string }) {
  const { t } = useLocale();
  const queryClient = useQueryClient();
  const [state, setState] = useState<WebPushState | null>(null);
  const [busy, setBusy] = useState(false);
  const [prompting, setPrompting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void getWebPushState()
      .then((s) => live && setState(s))
      .catch(() => live && setState('off'));
    return () => {
      live = false;
    };
  }, []);

  const toggle = async (on: boolean) => {
    setBusy(true);
    setError(null);
    try {
      if (on) {
        setPrompting(Notification.permission === 'default');
        setState(await enableWebPush(publicKey));
        // The browser was asked here, so the one-time offer has nothing left to offer.
        endWebPushOffer(queryClient);
      } else {
        await disableWebPush();
        setState('off');
      }
    } catch {
      setError(on ? t('settings.browserPushEnableFailed') : t('settings.browserPushDisableFailed'));
      setState(await getWebPushState().catch(() => 'off' as const));
    } finally {
      setPrompting(false);
      setBusy(false);
    }
  };

  const description =
    state === 'unsupported'
      ? t('settings.browserPushUnsupported')
      : state === 'blocked'
        ? t('settings.browserPushBlocked')
        : prompting
          ? t('settings.browserPushPrompt')
          : (error ?? t('settings.browserNotificationsDescription'));
  const title = t('settings.browserNotifications');
  return (
    <SettingsCard>
      <SettingsRow
        anchor={S.browserNotifications.anchor}
        title={title}
        description={description}
        control={
          <Switch
            aria-label={title}
            checked={state === 'on' || prompting}
            onCheckedChange={(v) => void toggle(v)}
            disabled={state === null || state === 'unsupported' || state === 'blocked'}
            loading={busy}
          />
        }
      />
    </SettingsCard>
  );
}

/**
 * Settings → Notifications: this browser's own switch, when the server sends web push, and which of a session's
 * moments alert your devices. Each switch saves when changed.
 */
export function NotificationsSettingsPage() {
  const { t } = useLocale();
  const { prefs, save } = usePreferences();
  // A server without a VAPID key, or older than web push, shows the page as it was: no This browser card.
  const webPush = useQuery({ queryKey: ['push', 'web-config'], queryFn: getWebPushConfig, retry: false });
  const publicKey = webPush.data ?? null;
  const devicesCard = (
    <SettingsCard>
      <SettingsRow
        anchor={S.notifySessionFinished.anchor}
        title={t('settings.notifySessionFinished')}
        description={t('settings.notifySessionFinishedDescription')}
        control={
          <Switch
            aria-label={t('settings.notifySessionFinished')}
            checked={prefs.notifySessionFinished ?? true}
            onCheckedChange={(v) => save.mutate({ notifySessionFinished: v })}
            loading={save.isPending}
          />
        }
      />
      <SettingsRow
        anchor={S.notifyAgentMessage.anchor}
        title={t('settings.notifyAgentMessage')}
        description={t('settings.notifyAgentMessageDescription')}
        control={
          <Switch
            aria-label={t('settings.notifyAgentMessage')}
            checked={prefs.notifyAgentMessage ?? true}
            onCheckedChange={(v) => save.mutate({ notifyAgentMessage: v })}
            loading={save.isPending}
          />
        }
      />
    </SettingsCard>
  );
  return (
    <div className="settings-page">
      <SettingsHeader title={t('settings.pageNotifications')} />
      {publicKey ? (
        <>
          <SettingsSection title={t('settings.notificationsThisBrowser')}>
            <ThisBrowserCard publicKey={publicKey} />
          </SettingsSection>
          <SettingsSection title={t('settings.notificationsAllDevices')}>{devicesCard}</SettingsSection>
        </>
      ) : (
        devicesCard
      )}
    </div>
  );
}
