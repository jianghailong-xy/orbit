import { UI_LANGUAGES, type UiLanguagePreference } from '@orbit/shared';
import { SettingsCard, SettingsHeader, SettingsRow } from '../../components/settings';
import { Segmented } from '../../components/ui/Segmented';
import { useLocale } from '../../lib/locale';
import { useThemeMode, type ThemeMode } from '../../lib/theme';
import { PERSONAL_SETTINGS as S } from './settingsIndex';

/** Settings → Appearance: theme and UI language, both account-synced and independent of Session Translation. */
export function AppearanceSettingsPage() {
  const { mode, setMode } = useThemeMode();
  const { preference, setPreference, t } = useLocale();
  return (
    <div className="settings-page">
      <SettingsHeader title="Appearance" />
      <SettingsCard>
        <SettingsRow
          anchor={S.theme.anchor}
          title={S.theme.titleKey ? t(S.theme.titleKey) : S.theme.title}
          description={S.theme.descriptionKey ? t(S.theme.descriptionKey) : S.theme.description}
          control={
            <Segmented<ThemeMode>
              aria-label="Theme"
              value={mode}
              onValueChange={setMode}
              options={[
                { label: t('settings.system'), value: 'system' },
                { label: t('settings.light'), value: 'light' },
                { label: t('settings.dark'), value: 'dark' },
              ]}
            />
          }
        />
        <SettingsRow
          anchor={S.uiLanguage.anchor}
          title={S.uiLanguage.titleKey ? t(S.uiLanguage.titleKey) : S.uiLanguage.title}
          description={S.uiLanguage.descriptionKey ? t(S.uiLanguage.descriptionKey) : S.uiLanguage.description}
          control={
            <Segmented<UiLanguagePreference>
              aria-label="Language"
              value={preference}
              onValueChange={setPreference}
              options={[
                { label: t('settings.system'), value: 'system' },
                ...UI_LANGUAGES.map((language) => ({ label: language.name, value: language.code })),
              ]}
            />
          }
        />
      </SettingsCard>
    </div>
  );
}
