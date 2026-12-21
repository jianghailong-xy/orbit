import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createTranslator,
  englishMessages,
  matchUiLanguage,
  type UiLanguage,
  type UiLanguagePreference,
} from '@orbit/shared';
import { api, getToken } from '../api';
import { meQuery, type Me } from './queries';
import { loadUiTranslator } from './uiLanguage';

export const UI_LANGUAGE_STORAGE_KEY = 'orbit-ui-language';

type Translator = ReturnType<typeof createTranslator>;
const englishTranslator: Translator = createTranslator('en', englishMessages);

function isUiLanguagePreference(value: unknown): value is UiLanguagePreference {
  return value === 'system' || value === 'en' || value === 'zh-Hans';
}

function readStoredPreference(): UiLanguagePreference {
  try {
    const raw = localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
    return isUiLanguagePreference(raw) ? raw : 'system';
  } catch {
    return 'system';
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

export interface LocaleContextValue {
  preference: UiLanguagePreference;
  resolved: UiLanguage;
  ready: boolean;
  t: Translator['t'];
  segments: Translator['segments'];
  setPreference: (next: UiLanguagePreference) => void;
}

const DEFAULT_LOCALE_CONTEXT: LocaleContextValue = {
  preference: 'system',
  resolved: 'en',
  ready: true,
  t: englishTranslator.t,
  segments: englishTranslator.segments,
  setPreference: () => {},
};

const LocaleContext = createContext<LocaleContextValue>(DEFAULT_LOCALE_CONTEXT);

export function LocaleProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [preference, setPreferenceState] = useState<UiLanguagePreference>(readStoredPreference);
  const [resolved, setResolved] = useState<UiLanguage>(() => resolveUiLanguage(readStoredPreference()));
  const [translatorState, setTranslatorState] = useState<{ language: UiLanguage; translator: Translator }>({
    language: 'en',
    translator: englishTranslator,
  });

  const me = useQuery({ ...meQuery(), enabled: !!getToken() });
  const serverUiLanguage = me.data?.preferences?.uiLanguage;

  // Adopt the account language when it arrives (sign-in, or a change synced via preferences.changed).
  useEffect(() => {
    if (!isUiLanguagePreference(serverUiLanguage)) return;
    setPreferenceState((cur) => (serverUiLanguage !== cur ? serverUiLanguage : cur));
  }, [serverUiLanguage]);

  // Persist preference locally for instant boot and cross-tab sync, and resolve against browser languages.
  useEffect(() => {
    const next = resolveUiLanguage(preference);
    setResolved(next);
    document.documentElement.lang = next;
    try {
      localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, preference);
    } catch {
      // Ignore storage quota/privacy-mode errors; in-memory state still updates immediately.
    }
  }, [preference]);

  // While following system, track live browser language changes.
  useEffect(() => {
    if (preference !== 'system') return;
    const onLanguageChange = () => {
      const next = resolveUiLanguage('system');
      setResolved(next);
      document.documentElement.lang = next;
    };
    window.addEventListener('languagechange', onLanguageChange);
    return () => window.removeEventListener('languagechange', onLanguageChange);
  }, [preference]);

  // Cross-tab sync via localStorage storage events.
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key !== UI_LANGUAGE_STORAGE_KEY) return;
      const next = isUiLanguagePreference(event.newValue) ? event.newValue : 'system';
      setPreferenceState((cur) => (next !== cur ? next : cur));
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Load the resolved catalog lazily (English is synchronous; zh-Hans loads its code-split chunk).
  useEffect(() => {
    if (resolved === 'en') {
      setTranslatorState({ language: 'en', translator: englishTranslator });
      return;
    }
    let active = true;
    void loadUiTranslator(resolved)
      .then((translator) => {
        if (active) setTranslatorState({ language: resolved, translator });
      })
      .catch(() => {
        // Keep the current translator if the lazy chunk fails to load.
      });
    return () => {
      active = false;
    };
  }, [resolved]);

  const setPreference = (next: UiLanguagePreference) => {
    setPreferenceState(next);
    if (!getToken()) return;
    qc.setQueryData<Me>(meQuery().queryKey, (prev) =>
      prev ? { ...prev, preferences: { ...prev.preferences, uiLanguage: next } } : prev,
    );
    void api('/users/me/preferences', { method: 'PATCH', body: { uiLanguage: next } }).catch(() => {});
  };

  return (
    <LocaleContext.Provider
      value={{
        preference,
        resolved,
        ready: translatorState.language === resolved,
        t: translatorState.translator.t,
        segments: translatorState.translator.segments,
        setPreference,
      }}
    >
      {children}
    </LocaleContext.Provider>
  );
}

export function useLocale(): LocaleContextValue {
  return useContext(LocaleContext);
}
