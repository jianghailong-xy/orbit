import { createTranslator, englishMessages, type UiLanguage } from '@orbit/shared';

export type Translator = ReturnType<typeof createTranslator>;
export const englishTranslator: Translator = createTranslator('en', englishMessages);

let activeTranslator: Translator = englishTranslator;
let activeLanguage: UiLanguage = 'en';

/** Set the currently loaded UI translator (called by LocaleProvider). */
export function setActiveTranslator(translator: Translator, language: UiLanguage = 'en'): void {
  activeTranslator = translator;
  activeLanguage = language;
}

/** The currently loaded UI translator, for non-React stores and pure helpers. */
export function currentTranslator(): Translator {
  return activeTranslator;
}

/** The currently loaded UI language, kept in sync with LocaleProvider. */
export function currentLanguage(): UiLanguage {
  return activeLanguage;
}
