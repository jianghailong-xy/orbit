import { ExportOutlined } from '@ant-design/icons';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import type { GithubAppChange, GithubAppSettings } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { Textarea } from '../components/ui/Textarea';
import { copyText } from '../lib/clipboard';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';

/** `GET` and `PUT /admin/integrations/github` (docs/github-workspace-design.md §5.1): never a secret, only whether one is saved. */
export const githubAppQuery = () =>
  queryOptions({
    queryKey: ['admin', 'integrations', 'github'] as const,
    queryFn: () => api<GithubAppSettings>('/admin/integrations/github'),
  });

export const GITHUB_SECRET_UNREADABLE = englishTranslator.t('admin.githubSecretUnreadable');

/** On for people only when switched on with both secrets saved and readable: what the nav's dot and the badge say. */
export const githubAppOn = (settings: GithubAppSettings): boolean =>
  settings.enabled && !settings.secretUnreadable && settings.secretSaved && settings.keySaved;

/** "7 people have connected GitHub · 12 workspaces were cloned". */
export function githubConnectedText(
  { connectedUsers, clonedWorkspaces }: GithubAppSettings,
  t: Translator['t'] = englishTranslator.t,
): string {
  const people = t('admin.githubConnectedUsers', { count: connectedUsers });
  const cloned = t('admin.githubClonedWorkspaces', { count: clonedWorkspaces });
  return t('admin.githubConnectedSummary', { people, cloned });
}

/**
 * Admin → Integrations → GitHub App (board 02): the App this deployment's accounts connect GitHub through.
 * The client secret and the private key go in and never come back out. Saving asks GitHub's GET /app
 * whether the App ID and the private key are a pair; the server refuses the save, and says why, when not.
 */
export function AdminGithubPage() {
  const { t, segments } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const saved = useQuery(githubAppQuery());
  const [draft, setDraft] = useState<{ enabled?: boolean; appId?: string; clientId?: string }>({});
  const [secret, setSecret] = useState('');
  const [key, setKey] = useState<string | null>(null);
  const ids = { title: useId(), enabled: useId(), appId: useId(), clientId: useId(), secret: useId(), key: useId() };

  const save = useMutation({
    mutationFn: (body: GithubAppChange) => api<GithubAppSettings>('/admin/integrations/github', { method: 'PUT', body }),
    onSuccess: (settings) => {
      qc.setQueryData(githubAppQuery().queryKey, settings);
      setDraft({});
      setSecret('');
      setKey(null);
      message.success(t('admin.githubSaveSuccess'));
    },
    onError: (e: Error) => message.error(t('admin.githubSaveError'), e.message),
  });

  const copy = async (url: string) => {
    if (await copyText(url)) message.success(t('admin.githubCallbackCopied'));
    else message.error(t('admin.githubCallbackCopyError'), t('admin.signInCopyManualHint'));
  };

  if (saved.isPending) {
    return (
      <div className="settings-page">
        <Spinner />
      </div>
    );
  }
  if (saved.isError) {
    return (
      <div className="settings-page">
        <SettingsHeader title={t('admin.navGithubApp')} />
        <p className="admin-signin-error" role="alert">
          {t('admin.githubLoadError', { error: saved.error.message })}
        </p>
      </div>
    );
  }

  const settings = saved.data;
  const on = githubAppOn(settings);
  const enabled = draft.enabled ?? on;
  const appId = draft.appId ?? settings.appId ?? '';
  const clientId = draft.clientId ?? settings.clientId;
  const keyText = key?.trim() ?? '';
  const changed =
    enabled !== on
    || appId.trim() !== (settings.appId ?? '')
    || clientId.trim() !== settings.clientId
    || secret.trim() !== ''
    || keyText !== '';
  const ready = appId.trim() !== '' && clientId.trim() !== '' && (settings.keySaved || keyText !== '');

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed || !ready || save.isPending) return;
    save.mutate({
      enabled,
      appId: appId.trim(),
      clientId: clientId.trim(),
      ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
      ...(keyText ? { privateKey: keyText } : {}),
    });
  };

  const readKeyFile = async (file: File | undefined) => {
    if (file) setKey(await file.text());
  };

  return (
    <form className="settings-page admin-form github-app-page" onSubmit={submit} aria-labelledby={ids.title}>
      <SettingsHeader
        title={t('admin.navGithubApp')}
        description={t('admin.githubDesc')}
      />
      {settings.secretUnreadable && (
        <div className="admin-signin-warning" role="alert">
          {t('admin.githubSecretUnreadable')}
        </div>
      )}
      <SettingsSection
        title={<span id={ids.title}>{t('admin.navGithubApp')}</span>}
        action={<Badge tone={on ? 'success' : 'default'}>{on ? t('common.on') : t('common.off')}</Badge>}
      >
        <SettingsCard>
          <SettingsRow
            title={<span id={ids.enabled}>{t('admin.githubEnableLabel')}</span>}
            description={t('admin.githubEnableDesc')}
            control={<Switch aria-labelledby={ids.enabled} checked={enabled} onCheckedChange={(value) => setDraft((d) => ({ ...d, enabled: value }))} />}
          />
          <SettingsRow
            title={<label htmlFor={ids.appId}>{t('admin.githubAppIdLabel')}</label>}
            description={
              settings.slug ? (
                renderSegments(segments('admin.githubAppIdChecked', { slug: settings.slug }), {
                  0: (children) => <b>{children}</b>,
                })
              ) : (
                t('admin.githubAppIdDesc')
              )
            }
            control={
              <Input
                id={ids.appId}
                className="admin-row-input"
                value={appId}
                inputMode="numeric"
                placeholder="1043271"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft((d) => ({ ...d, appId: e.target.value }))}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.clientId}>{t('admin.signInClientId')}</label>}
            description={t('admin.githubClientIdDesc')}
            control={
              <Input
                id={ids.clientId}
                className="admin-row-input"
                value={clientId}
                placeholder="Iv23li…"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft((d) => ({ ...d, clientId: e.target.value }))}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.secret}>{t('admin.signInClientSecret')}</label>}
            description={
              settings.secretSaved && !settings.secretUnreadable
                ? t('admin.signInSecretSavedDesc')
                : t('admin.signInSecretEmptyDesc')
            }
            control={
              <Input
                id={ids.secret}
                className="admin-row-input"
                type="password"
                value={secret}
                placeholder={
                  settings.secretSaved && !settings.secretUnreadable
                    ? t('admin.githubSecretSavedPlaceholder')
                    : t('admin.signInSecretEmptyPlaceholder')
                }
                autoComplete="new-password"
                spellCheck={false}
                onChange={(e) => setSecret(e.target.value)}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.key}>{t('admin.githubPrivateKeyLabel')}</label>}
            description={
              settings.keySaved && key === null ? (
                t('admin.githubPrivateKeySavedDesc')
              ) : (
                renderSegments(segments('admin.githubPrivateKeyEmptyDesc'), {
                  0: (children) => (
                    <label className="github-app-file">
                      {children}
                      <input type="file" accept=".pem" hidden onChange={(e) => void readKeyFile(e.target.files?.[0])} />
                    </label>
                  ),
                })
              )
            }
            control={
              settings.keySaved && key === null ? (
                <Button size="small" onClick={() => setKey('')}>
                  {t('admin.githubPrivateKeyReplace')}
                </Button>
              ) : (
                <Textarea
                  id={ids.key}
                  className="admin-row-input"
                  value={key ?? ''}
                  rows={3}
                  placeholder="-----BEGIN RSA PRIVATE KEY-----"
                  spellCheck={false}
                  onChange={(e) => setKey(e.target.value)}
                />
              )
            }
          />
          <SettingsRow
            title={t('admin.githubCallbackUrlLabel')}
            description={
              <>
                <code className="admin-row-code">{settings.callbackUrl}</code>
                <br />
                {t('admin.githubCallbackUrlHint')}
              </>
            }
            control={
              <Button size="small" onClick={() => void copy(settings.callbackUrl)}>
                {t('admin.copy')}
              </Button>
            }
          />
          <SettingsRow title={t('admin.githubConnectedAccounts')} description={githubConnectedText(settings, t)} />
        </SettingsCard>
      </SettingsSection>
      <div className="admin-form-actions">
        <Button variant="primary" type="submit" disabled={!changed || !ready} loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>

      <SettingsSection title={t('admin.githubRegisterSection')}>
        <SettingsCard>
          <ol className="github-app-step-list">
            <li>
              {renderSegments(segments('admin.githubRegisterStep1'), {
                0: (children) => <b>{children}</b>,
                1: (children) => (
                  <a href="https://github.com/settings/apps/new" target="_blank" rel="noreferrer">
                    {children} <ExportOutlined />
                  </a>
                ),
              })}
            </li>
            <li>
              {renderSegments(segments('admin.githubRegisterStep2'), {
                0: (children) => <b>{children}</b>,
                1: (children) => <b>{children}</b>,
                2: (children) => <b>{children}</b>,
              })}
            </li>
            <li>
              {renderSegments(segments('admin.githubRegisterStep3'), {
                0: (children) => <b>{children}</b>,
              })}
            </li>
            <li>
              {renderSegments(segments('admin.githubRegisterStep4'), {
                0: (children) => <b>{children}</b>,
                1: (children) => <code>{children}</code>,
                2: (children) => <code>{children}</code>,
                3: (children) => <code>{children}</code>,
                4: (children) => <code>{children}</code>,
                5: (children) => <code>{children}</code>,
                6: (children) => <code>{children}</code>,
                7: (children) => <code>{children}</code>,
                8: (children) => <b>{children}</b>,
              })}
            </li>
            <li>
              {renderSegments(segments('admin.githubRegisterStep5'), {
                0: (children) => <b>{children}</b>,
              })}
            </li>
            <li>
              {renderSegments(segments('admin.githubRegisterStep6'), {
                0: (children) => <b>{children}</b>,
                1: (children) => <b>{children}</b>,
              })}
            </li>
          </ol>
        </SettingsCard>
      </SettingsSection>
    </form>
  );
}
