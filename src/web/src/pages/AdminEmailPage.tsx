import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type FormEvent } from 'react';
import { formatUiDate, type UiLanguage } from '@orbit/shared';
import { api } from '../api';
import { SettingsCard, SettingsHeader, SettingsRow, SettingsSection } from '../components/settings';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Input } from '../components/ui/Input';
import { Spinner } from '../components/ui/Spinner';
import { Switch } from '../components/ui/Switch';
import { englishTranslator, renderSegments, useLocale, type Translator } from '../lib/locale';
import { useToast } from '../lib/toast';
import { Tooltip } from '../components/ui/Tooltip';

type EmailMissing = 'SWITCH' | 'API_KEY' | 'FROM' | 'API_KEY_UNREADABLE';

/** `GET` and `PUT /admin/email` (docs/welcome-email-design.md §3.1): never the key, only whether one is saved and still decrypts. */
export interface EmailSettings {
  enabled: boolean;
  hasApiKey: boolean;
  apiKeyUnreadable: boolean;
  fromAddress: string;
  replyTo: string;
  /** What an empty Reply-To stands for: the earliest administrator's address. */
  replyToDefault: string | null;
  welcomeEnabled: boolean;
  on: boolean;
  missing: EmailMissing[];
  lastWeek: { sent: number; failed: number; failures: Array<{ email: string; at: string; error: string }> };
}

/** `POST /admin/email/test`: what Resend answered. */
type TestResult = { ok: true; to: string; resendId: string } | { ok: false; to: string; status: number | null; error: string };

export const EMAIL_SETTINGS_TITLE = englishTranslator.t('admin.emailOutgoingTitle');
export const RESEND_KEYS_URL = 'https://resend.com/api-keys';
export const KEY_UNREADABLE_WARNING = englishTranslator.t('admin.emailKeyUnreadableWarning');

/** What the card says while it is Off and something besides the key's readability is missing. */
export function missingSentence(missing: EmailMissing[], t: Translator['t'] = englishTranslator.t): string | null {
  const hasKey = missing.includes('API_KEY');
  const hasFrom = missing.includes('FROM');
  if (hasKey && hasFrom) return t('admin.emailMissingBoth');
  if (hasKey) return t('admin.emailMissingApiKey');
  if (hasFrom) return t('admin.emailMissingFrom');
  if (missing.includes('SWITCH')) return t('admin.emailMissingSwitch');
  return null;
}

export function testResultText(result: TestResult, t: Translator['t'] = englishTranslator.t): string {
  if (result.ok) return t('admin.emailTestSent', { to: result.to, resendId: result.resendId });
  if (result.status === null) return t('admin.emailTestFailed', { error: result.error });
  return t('admin.emailTestFailedStatus', { status: String(result.status), error: result.error });
}

/** An attempt's time, to the minute: "Nov 11, 2026, 4:21 AM". */
export const attemptTime = (iso: string, locale: UiLanguage = 'en'): string =>
  formatUiDate(new Date(iso), locale, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });

export const emailSettingsQuery = () =>
  queryOptions({
    queryKey: ['admin', 'email'] as const,
    queryFn: () => api<EmailSettings>('/admin/email'),
  });

/**
 * Admin → Email (docs/welcome-email-design.md §3.1): the Resend key this deployment sends with, From,
 * Reply-To, and whether new accounts get a welcome email. Shaped like Admin → Sign-in: the key goes in
 * and never comes back, a save that leaves it empty keeps the saved one, and a key the server can no
 * longer decrypt is a warning asking for it again. A save holds at once; Send test email sends with the
 * saved setting to the administrator and shows what Resend answered.
 */
export function AdminEmailPage() {
  const { t, segments, resolved } = useLocale();
  const message = useToast();
  const qc = useQueryClient();
  const saved = useQuery(emailSettingsQuery());
  const [draft, setDraft] = useState<{ enabled?: boolean; fromAddress?: string; replyTo?: string; welcomeEnabled?: boolean }>({});
  const [apiKey, setApiKey] = useState('');
  const [test, setTest] = useState<TestResult | null>(null);
  const [showFailures, setShowFailures] = useState(false);
  const ids = { title: useId(), enabled: useId(), key: useId(), from: useId(), replyTo: useId(), welcome: useId() };

  const save = useMutation({
    mutationFn: (body: { enabled: boolean; fromAddress: string; replyTo: string; welcomeEnabled: boolean; apiKey?: string }) =>
      api<EmailSettings>('/admin/email', { method: 'PUT', body }),
    onSuccess: (settings) => {
      qc.setQueryData(emailSettingsQuery().queryKey, settings);
      setDraft({});
      setApiKey('');
      message.success(t('admin.emailSaveSuccess'));
    },
    onError: (e: Error) => message.error(t('admin.emailSaveError'), e.message),
  });
  const sendTest = useMutation({
    mutationFn: () => api<TestResult>('/admin/email/test', { method: 'POST' }),
    onMutate: () => setTest(null),
    onSuccess: (result) => setTest(result),
    onError: (e: Error) => setTest({ ok: false, to: '', status: null, error: e.message }),
  });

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
        <SettingsHeader title={t('admin.navEmail')} />
        <p className="admin-signin-error" role="alert">
          {t('admin.emailLoadError', { error: saved.error.message })}
        </p>
      </div>
    );
  }

  const settings = saved.data;
  const enabled = draft.enabled ?? settings.enabled;
  const fromAddress = draft.fromAddress ?? settings.fromAddress;
  const replyTo = draft.replyTo ?? settings.replyTo;
  const welcomeEnabled = draft.welcomeEnabled ?? settings.welcomeEnabled;
  const changed =
    enabled !== settings.enabled
    || fromAddress.trim() !== settings.fromAddress
    || replyTo.trim() !== settings.replyTo
    || welcomeEnabled !== settings.welcomeEnabled
    || apiKey.trim() !== '';
  const offNote = settings.on ? null : missingSentence(settings.missing, t);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!changed || save.isPending) return;
    save.mutate({
      enabled,
      fromAddress: fromAddress.trim(),
      replyTo: replyTo.trim(),
      welcomeEnabled,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
    });
  };

  return (
    <form className="settings-page admin-form" onSubmit={submit} aria-labelledby={ids.title}>
      <SettingsHeader title={t('admin.navEmail')} description={t('admin.emailDesc')} />
      {settings.apiKeyUnreadable && (
        <div className="admin-email-result admin-email-result-error" role="alert">
          {t('admin.emailKeyUnreadableWarning')}
        </div>
      )}
      <SettingsSection
        title={<span id={ids.title}>{t('admin.emailOutgoingTitle')}</span>}
        description={offNote ?? undefined}
        action={<Badge tone={settings.on ? 'success' : 'default'}>{settings.on ? t('common.on') : t('common.off')}</Badge>}
      >
        <SettingsCard>
          <SettingsRow
            title={<span id={ids.enabled}>{t('admin.emailEnableLabel')}</span>}
            description={t('admin.emailEnableDesc')}
            control={<Switch aria-labelledby={ids.enabled} checked={enabled} onCheckedChange={(value) => setDraft((d) => ({ ...d, enabled: value }))} />}
          />
          <SettingsRow
            title={<label htmlFor={ids.key}>{t('admin.emailResendKeyLabel')}</label>}
            description={renderSegments(segments('admin.emailResendKeyDesc'), {
              0: (children) => (
                <a href={RESEND_KEYS_URL} target="_blank" rel="noreferrer">
                  {children}
                </a>
              ),
            })}
            control={
              <Input
                id={ids.key}
                className="admin-row-input"
                type="password"
                value={apiKey}
                placeholder={
                  settings.apiKeyUnreadable
                    ? t('admin.emailKeyUnreadablePlaceholder')
                    : settings.hasApiKey
                      ? t('admin.emailKeySavedPlaceholder')
                      : 're_…'
                }
                autoComplete="new-password"
                spellCheck={false}
                onChange={(e) => setApiKey(e.target.value)}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.from}>{t('admin.emailFromLabel')}</label>}
            description={t('admin.emailFromDesc')}
            control={
              <Input
                id={ids.from}
                className="admin-row-input"
                value={fromAddress}
                placeholder="Orbit <orbit@example.com>"
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft((d) => ({ ...d, fromAddress: e.target.value }))}
              />
            }
          />
          <SettingsRow
            title={<label htmlFor={ids.replyTo}>{t('admin.emailReplyToLabel')}</label>}
            description={t('admin.emailReplyToDesc')}
            control={
              <Input
                id={ids.replyTo}
                className="admin-row-input"
                value={replyTo}
                placeholder={settings.replyToDefault ?? 'admin@example.com'}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => setDraft((d) => ({ ...d, replyTo: e.target.value }))}
              />
            }
          />
          <SettingsRow
            title={t('admin.emailTestLabel')}
            description={
              test ? (
                <span className={test.ok ? 'admin-email-ok' : 'admin-email-failed'} role="status">
                  {testResultText(test, t)}
                </span>
              ) : (
                t('admin.emailTestDesc')
              )
            }
            control={
              <Tooltip content={changed ? t('admin.emailSaveFirstTooltip') : undefined} align="end">
                <span style={{ display: 'inline-flex' }}>
                  <Button
                    size="small"
                    onClick={() => sendTest.mutate()}
                    loading={sendTest.isPending}
                    disabled={changed || !settings.hasApiKey}
                  >
                    {t('admin.emailSendTest')}
                  </Button>
                </span>
              </Tooltip>
            }
          />
          <SettingsRow
            title={t('admin.emailLast7Days')}
            description={
              showFailures && settings.lastWeek.failures.length > 0 ? (
                <ul className="admin-email-failures">
                  {settings.lastWeek.failures.map((f) => (
                    <li key={`${f.email}-${f.at}`}>
                      {f.email} · {attemptTime(f.at, resolved)} · <span className="admin-email-failed">{f.error}</span>
                    </li>
                  ))}
                </ul>
              ) : (
                renderSegments(
                  segments('admin.emailSentFailed', {
                    sent: String(settings.lastWeek.sent),
                    failed: String(settings.lastWeek.failed),
                  }),
                  {
                    0: (children) => (
                      <span className={settings.lastWeek.failed > 0 ? 'admin-email-failed' : undefined}>{children}</span>
                    ),
                  },
                )
              )
            }
            control={
              settings.lastWeek.failed > 0 ? (
                <Button size="small" variant="text" onClick={() => setShowFailures((v) => !v)}>
                  {showFailures ? t('admin.emailHideFailures') : t('admin.emailShowFailures')}
                </Button>
              ) : undefined
            }
          />
        </SettingsCard>
      </SettingsSection>

      <SettingsSection title={t('admin.emailWelcomeSection')}>
        <SettingsCard>
          <SettingsRow
            title={<span id={ids.welcome}>{t('admin.emailWelcomeLabel')}</span>}
            description={t('admin.emailWelcomeDesc')}
            control={
              <Switch
                aria-labelledby={ids.welcome}
                checked={welcomeEnabled}
                onCheckedChange={(value) => setDraft((d) => ({ ...d, welcomeEnabled: value }))}
              />
            }
          />
        </SettingsCard>
      </SettingsSection>

      <div className="admin-form-actions">
        <Button variant="primary" type="submit" disabled={!changed} loading={save.isPending}>
          {t('common.save')}
        </Button>
      </div>
    </form>
  );
}
