export const UI_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'zh-Hans', name: '简体中文' },
] as const;

export type UiLanguage = (typeof UI_LANGUAGES)[number]['code'];
export type UiLanguagePreference = 'system' | UiLanguage;

/** Choose the first supported candidate, with an explicit English fallback for Traditional Chinese. */
export function matchUiLanguage(candidates: readonly string[]): UiLanguage {
  for (const candidate of candidates) {
    const tag = candidate.toLowerCase();
    if (/^zh-hant(?:-|$)|^zh-(tw|hk|mo)(?:-|$)|^en(?:-|$)/.test(tag)) return 'en';
    if (/^zh-hans(?:-|$)|^zh-(cn|sg)(?:-|$)|^zh$/.test(tag)) return 'zh-Hans';
  }
  return 'en';
}
