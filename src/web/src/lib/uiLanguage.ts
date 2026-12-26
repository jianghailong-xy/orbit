import { createTranslator, englishMessages, matchUiLanguage, type UiLanguagePreference, type UiLanguage } from '@orbit/shared';

/** Resolve the English catalog immediately and fetch the Chinese catalog only on demand. */
export async function loadUiTranslator(language: UiLanguage) {
  if (language === 'en') return createTranslator(language, englishMessages);
  const { messages } = await import('@orbit/shared/i18n/zh-Hans');
  return createTranslator(language, messages);
}

export const UI_LANGUAGE_STORAGE_KEY = 'orbit-ui-language';

export function isUiLanguagePreference(value: unknown): value is UiLanguagePreference {
  return value === 'system' || value === 'en' || value === 'zh-Hans';
}

export function readStoredPreference(): UiLanguagePreference {
  try {
    const raw = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
    return isUiLanguagePreference(raw) ? raw : 'system';
  } catch {
    return inMemoryPreference;
  }
}

function browserCandidates(): readonly string[] {
  if (typeof navigator === 'undefined') return [];
  if (Array.isArray(navigator.languages) && navigator.languages.length > 0) return navigator.languages;
  return navigator.language ? [navigator.language] : [];
}

export function resolveUiLanguage(preference: UiLanguagePreference, candidates: readonly string[] = browserCandidates()): UiLanguage {
  return preference === 'system' ? matchUiLanguage(candidates) : preference;
}


let inMemoryPreference: UiLanguagePreference = 'system';

export function storeUiPreference(preference: UiLanguagePreference) {
  inMemoryPreference = preference;
  try { localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, preference); } catch { /* storage unavailable */ }
}

export function requestUiLanguage(): UiLanguage {
  return resolveUiLanguage(readStoredPreference());
}
