import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Select } from '../components/ui/Select';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { copyText } from '../lib/clipboard';
import { authMethodsQuery } from '../lib/googleLink';
import { englishTranslator, useLocale } from '../lib/locale';
import { useToast } from '../lib/toast';

type SignupPolicy = 'EXISTING_ACCOUNTS' | 'OPEN';

/** `GET` and `PUT /admin/sign-in/google` (docs/google-sign-in-design.md §6, §7.1): never the secret, only whether one is saved and whether it still decrypts. */
export interface GoogleSignInSettings {
  enabled: boolean;
  clientId: string;
  hasSecret: boolean;
  /** A secret is saved and `PROVIDER_SECRET_KEY` can no longer decrypt it: Google sign-in is not working. */
  secretUnreadable: boolean;
  signupPolicy: SignupPolicy;
  /** What to register in the Google Cloud console as the client's authorized redirect URI. */
  redirectUri: string;
}

export interface EmailSignInSettings {
  allowSignup: boolean;
  emailChannelOn: boolean;
}

export const SIGN_IN_SETTINGS_TITLE = englishTranslator.t('admin.signInGoogleTitle');
/** Said wherever open sign-up is chosen (§5.6, §7.1). */
export const OPEN_SIGNUP_WARNING = englishTranslator.t('admin.signInOpenSignupWarning');
export const INCOMPLETE_WARNING = englishTranslator.t('admin.signInIncompleteWarning');
/**
 * Said when the saved secret no longer decrypts (§7.1): the switch may read on, but nobody can sign in
 * with Google until the secret is entered again. Entering the secret is the fix, so say so.
 */
export const SECRET_UNREADABLE_WARNING = englishTranslator.t('admin.signInSecretUnreadableWarning');
export const EMAIL_OPEN_SIGNUP_WARNING = englishTranslator.t('admin.signInEmailOpenSignupWarning');
export const EMAIL_CHANNEL_OFF_WARNING = englishTranslator.t('admin.signInEmailChannelOffWarning');

export const googleSignInSettingsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sign-in', 'google'] as const,
    queryFn: () => api<GoogleSignInSettings>('/admin/sign-in/google'),
  });

export const emailSignInSettingsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'sign-in', 'email'] as const,
    queryFn: () => api<EmailSignInSettings>('/admin/sign-in/email'),
  });

/**
 * The admin area's Sign-in settings (docs/google-sign-in-design.md §7.1): the Google OAuth client this
 * server signs people in with, and who may sign up through it. The client secret goes in and never
 * comes back: the field is always empty, says whether one is saved, and a save that leaves it empty
 * keeps the saved one. Google sign-in is on only when it is switched on and both the client ID and the
 * secret are saved — and the saved secret still decrypts: one `PROVIDER_SECRET_KEY` rotation leaves the
 * row in place, and the page says so and asks for the secret again instead of showing On. Every save
 * answers the setting as the server now holds it, which is what the page shows from then on.
 */
export function AdminSignInPage() {
  const { t } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const saved = useQuery(googleSignInSettingsQuery());
  const savedEmail = useQuery(emailSignInSettingsQuery());
  /** The fields being edited, over the saved ones; a field not touched shows what is saved. */
  const [draft, setDraft] = useState<{ enabled?: boolean; clientId?: string; signupPolicy?: SignupPolicy; allowEmailSignup?: boolean }>({});
  const [secret, setSecret] = useState('');
  const ids = {
    title: useId(),
    enabled: useId(),
    clientId: useId(),
    secret: useId(),
    policy: useId(),
    emailTitle: useId(),
    emailSignup: useId(),
  };

  const save = useMutation({
    mutationFn: async (input: {
      google?: { enabled: boolean; clientId: string; signupPolicy: SignupPolicy; clientSecret?: string };
      email?: { allowSignup: boolean };
    }) => {
      const [googleResult, emailResult] = await Promise.all([
        input.google
          ? api<GoogleSignInSettings>('/admin/sign-in/google', { method: 'PUT', body: input.google })
          : Promise.resolve(undefined),
        input.email
          ? api<EmailSignInSettings>('/admin/sign-in/email', { method: 'PUT', body: input.email })
          : Promise.resolve(undefined),
      ]);
      return { googleResult, emailResult };
    },
    onSuccess: ({ googleResult, emailResult }) => {
      if (googleResult) qc.setQueryData(googleSignInSettingsQuery().queryKey, googleResult);
      if (emailResult) qc.setQueryData(emailSignInSettingsQuery().queryKey, emailResult);
      void qc.invalidateQueries({ queryKey: authMethodsQuery().queryKey });
      setDraft({});
      setSecret('');
      message.success(t('admin.signInSaveSuccess'));
    },
    onError: (e: Error) => message.error(t('admin.signInSaveError'), e.message),
  });

  const copy = async (uri: string) => {
    if (await copyText(uri)) message.success(t('admin.signInRedirectCopied'));
    else message.error(t('admin.signInRedirectCopyError'), t('admin.signInCopyManualHint'));
  };

  if (saved.isPending || savedEmail.isPending) {
    return (
      <div className="settings-page">
        <Spinner />
      </div>
    );
  }
  if (saved.isError || savedEmail.isError) {
    const loadError = saved.error ?? savedEmail.error;
    return (
      <div className="settings-page">
        <SettingsHeader title={t('admin.navSignIn')} />
        <p className="admin-signin-error" role="alert">
          {t('admin.signInLoadError', { error: loadError?.message ?? '' })}
        </p>
      </div>
    );
  }

  const settings = saved.data;
  const emailSettings = savedEmail.data;
  const enabled = draft.enabled ?? settings.enabled;
  const clientId = draft.clientId ?? settings.clientId;
  const signupPolicy = draft.signupPolicy ?? settings.signupPolicy;
  const allowEmailSignup = draft.allowEmailSignup ?? emailSettings.allowSignup;
  const googleChanged =
    enabled !== settings.enabled
    || clientId.trim() !== settings.clientId
    || signupPolicy !== settings.signupPolicy
    || secret.trim() !== '';
  const emailChanged = allowEmailSignup !== emailSettings.allowSignup;
  const changed = googleChanged || emailChanged;
  const on = settings.enabled && settings.clientId !== '' && settings.hasSecret && !settings.secretUnreadable;
  const emailSignupOn = emailSettings.allowSignup && emailSettings.emailChannelOn;
  const incomplete = enabled && (clientId.trim() === '' || (!settings.hasSecret && secret.trim() === ''));

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed || save.isPending) return;
    save.mutate({
      ...(googleChanged
        ? {
            google: {
              enabled,
              clientId: clientId.trim(),
              signupPolicy,
              ...(secret.trim() ? { clientSecret: secret.trim() } : {}),
            },
          }
        : {}),
      ...(emailChanged ? { email: { allowSignup: allowEmailSignup } } : {}),
    });
  };

  return (
    <form className="settings-page admin-form" onSubmit={submit} aria-labelledby={ids.title}>
      <SettingsHeader
        title={t('admin.navSignIn')}
        description={t('admin.signInDesc')}
      />
      {settings.secretUnreadable && (
        <div className="admin-signin-warning" role="alert">
          {t('admin.signInSecretUnreadableWarning')}
        </div>
      )}
      <SettingsSection
        title={<span id={ids.title}>{t('admin.signInGoogleTitle')}</span>}
        action={<Badge tone={on ? 'success' : 'default'}>{on ? t('common.on') : t('common.off')}</Badge>}
      >
        <SettingsCard>
          <SettingsRow
            title={<span id={ids.enabled}>{t('admin.signInAllowGoogle')}</span>}
            description={t('admin.signInAllowGoogleDesc')}
            control={
              <Switch
                aria-labelledby={ids.enabled}
                checked={enabled}
                onCheckedChange={(value) => setDraft((d) => ({ ...d, enabled: value }))}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.clientId}>{t('admin.signInClientId')}</label>}
            description={t('admin.signInClientIdDesc')}
            control={
              <Input
                id={ids.clientId}
                className="admin-row-input"
                value={clientId}
                placeholder="1234567890-abc.apps.googleusercontent.com"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft((d) => ({ ...d, clientId: e.target.value }))}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.secret}>{t('admin.signInClientSecret')}</label>}
            description={
              settings.secretUnreadable
                ? t('admin.signInSecretUnreadableDesc')
                : settings.hasSecret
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
                  settings.secretUnreadable
                    ? t('admin.signInSecretUnreadablePlaceholder')
                    : settings.hasSecret
                      ? t('admin.signInSecretSavedPlaceholder')
                      : t('admin.signInSecretEmptyPlaceholder')
                }
                autoComplete="new-password"
                spellCheck={false}
                onChange={(e) => setSecret(e.target.value)}
              />
            }
          />
          <SettingsRow
            title={<span id={ids.policy}>{t('admin.signInPolicyTitle')}</span>}
            description={
              signupPolicy === 'OPEN'
                ? t('admin.signInPolicyOpenDesc')
                : t('admin.signInPolicyExistingDesc')
            }
            control={
              <Select<SignupPolicy>
                aria-labelledby={ids.policy}
                style={{ width: 240 }}
                value={signupPolicy}
                options={[
                  { value: 'EXISTING_ACCOUNTS', label: t('admin.signInPolicyExistingOption') },
                  { value: 'OPEN', label: t('admin.signInPolicyOpenOption') },
                ]}
                onValueChange={(value) => value && setDraft((d) => ({ ...d, signupPolicy: value }))}
              />
            }
          />
          <SettingsRow
            title={t('admin.signInRedirectUri')}
            description={<code className="admin-row-code">{settings.redirectUri}</code>}
            control={
              <Button size="small" onClick={() => void copy(settings.redirectUri)}>
                {t('admin.copy')}
              </Button>
            }
          />
        </SettingsCard>
        {signupPolicy === 'OPEN' && (
          <div className="admin-signin-warning admin-form-note" role="note">
            {t('admin.signInOpenSignupWarning')}
          </div>
        )}
        {incomplete && <div className="admin-signin-note">{t('admin.signInIncompleteWarning')}</div>}
      </SettingsSection>
      <SettingsSection
        title={<span id={ids.emailTitle}>{t('admin.signInEmailTitle')}</span>}
        action={<Badge tone={emailSignupOn ? 'success' : 'default'}>{emailSignupOn ? t('common.on') : t('common.off')}</Badge>}
      >
        <SettingsCard>
          <SettingsRow
            title={<span id={ids.emailSignup}>{t('admin.signInAllowEmailSignup')}</span>}
            description={t('admin.signInAllowEmailSignupDesc')}
            control={
              <Switch
                aria-labelledby={ids.emailSignup}
                checked={allowEmailSignup}
                onCheckedChange={(value) => setDraft((d) => ({ ...d, allowEmailSignup: value }))}
              />
            }
          />
          <SettingsRow
            title={t('admin.signInEmailPasswordResetTitle')}
            description={
              emailSettings.emailChannelOn
                ? t('admin.signInEmailPasswordResetOnDesc')
                : t('admin.signInEmailPasswordResetOffDesc')
            }
            control={
              <Badge tone={emailSettings.emailChannelOn ? 'success' : 'default'}>
                {emailSettings.emailChannelOn ? t('common.on') : t('common.off')}
              </Badge>
            }
          />
        </SettingsCard>
        {allowEmailSignup && (
          <div className="admin-signin-warning admin-form-note" role="note">
            {t('admin.signInEmailOpenSignupWarning')}
          </div>
        )}
        {allowEmailSignup && !emailSettings.emailChannelOn && (
          <div className="admin-signin-note">{t('admin.signInEmailChannelOffWarning')}</div>
        )}
      </SettingsSection>
      <div className="admin-form-actions">
        <Button variant="primary" type="submit" disabled={!changed} loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
