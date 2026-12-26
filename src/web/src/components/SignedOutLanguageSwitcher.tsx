import { UI_LANGUAGES, type UiLanguagePreference } from '@orbit/shared';
import { useLocale } from '../lib/locale';

/**
 * Compact UI language switcher for signed-out app-adjacent routes (`/login`, `/enroll`, `/setup`,
 * `/cli-login`, `/delete-account`, `/delete-data`). Persists to `localStorage['orbit-ui-language']`
 * via `LocaleContext.setPreference`.
 */
export function SignedOutLanguageSwitcher({ className }: { className?: string }) {
  const { preference, setPreference, t } = useLocale();
  return (
    <select
      aria-label={t('settings.language')}
      className={className}
      value={preference}
      onChange={(e) => setPreference(e.target.value as UiLanguagePreference)}
      style={{
        height: 30,
        padding: '0 8px',
        borderRadius: 999,
        border: '1px solid var(--border-subtle)',
        background: 'transparent',
        color: 'var(--text-2)',
        fontSize: 13,
        cursor: 'pointer',
      }}
    >
      <option value="system">{t('settings.system')}</option>
      {UI_LANGUAGES.map((lang) => (
        <option key={lang.code} value={lang.code}>
          {lang.name}
        </option>
      ))}
    </select>
  );
}
