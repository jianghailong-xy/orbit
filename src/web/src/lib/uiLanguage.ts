import { createTranslator, englishMessages, matchUiLanguage, type UiLanguagePreference, type UiLanguage } from '@orbit/shared';

/** Resolve the English catalog immediately and fetch the Chinese catalog only on demand. */
export async function loadUiTranslator(language: UiLanguage) {
  if (language === 'en') return createTranslator(language, englishMessages);
  const { messages } = await import('@orbit/shared/i18n/zh-Hans');
  return createTranslator(language, messages);
}

export const UI_LANGUAGE_STORAGE_KEY = 'orbit-ui-language';

export function uiLanguagePreference(value: unknown): UiLanguagePreference {
  if (value === 'system' || value === 'en' || value === 'zh-Hans') return value;
  return typeof location !== 'undefined' && location.hostname === 'orbitd.work' ? 'zh-Hans' : 'system';
}

export function readStoredPreference(): UiLanguagePreference {
  try {
    return uiLanguagePreference(localStorage.getItem(UI_LANGUAGE_STORAGE_KEY));
  } catch {
    return uiLanguagePreference(inMemoryPreference);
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


let inMemoryPreference: UiLanguagePreference | undefined;

export function storeUiPreference(preference: UiLanguagePreference) {
  inMemoryPreference = preference;
  try { localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, preference); } catch { /* storage unavailable */ }
}

export function requestUiLanguage(): UiLanguage {
  return resolveUiLanguage(readStoredPreference());
}
