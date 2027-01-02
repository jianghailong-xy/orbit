import { createTranslator, englishMessages, matchUiLanguage, type UiLanguagePreference, type UiLanguage } from '@orbit/shared';

type Messages = typeof englishMessages;

/** Whether `message` can be formatted with what this build passes for `english`; the formatter throws otherwise. */
function takesSameParams(message: unknown, english: unknown): boolean {
  const params = (value: unknown) => [...JSON.stringify(value).matchAll(/\["(arg|plural)","(\w+)"/gu)];
  const known = params(english);
  return params(message).every(([, kind, name]) => known.some((k) => k[2] === name && (kind === 'arg' || k[1] === 'plural')));
}

/**
 * The Chinese catalog of the build now deployed, at the one address every build serves it from (vite.config.ts). A tab
 * opened before the last deploy reads it here, since the chunk its own build named is gone. A message that build
 * dropped, or gave other params, stays English.
 */
async function deployedChineseMessages(): Promise<Messages> {
  const response = await fetch('/i18n/zh-Hans.json');
  if (!response.ok) throw new Error(`zh-Hans catalog: ${response.status}`);
  const deployed = (await response.json()) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(englishMessages).map(([key, english]) => [
      key,
      deployed[key] && takesSameParams(deployed[key], english) ? deployed[key] : english,
    ]),
  ) as unknown as Messages;
}

/** Resolve the English catalog immediately and fetch the Chinese catalog only on demand. */
export async function loadUiTranslator(language: UiLanguage) {
  if (language === 'en') return createTranslator(language, englishMessages);
  const messages = await import('@orbit/shared/i18n/zh-Hans').then((catalog) => catalog.messages, deployedChineseMessages);
  return createTranslator(language, messages);
}

export const UI_LANGUAGE_STORAGE_KEY = 'orbit-ui-language';

export function isOrbitdWorkHost(hostname: string = typeof location !== 'undefined' ? location.hostname : ''): boolean {
  return hostname === 'orbitd.work' || hostname === 'www.orbitd.work';
}

export function uiLanguagePreference(value: unknown): UiLanguagePreference {
  if (value === 'system' || value === 'en' || value === 'zh-Hans') return value;
  return isOrbitdWorkHost() ? 'zh-Hans' : 'system';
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
