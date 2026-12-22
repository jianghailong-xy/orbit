import { createContext, Fragment, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createTranslator,
  englishMessages,
  type Segment,
  type UiLanguage,
  type UiLanguagePreference,
} from '@orbit/shared';
import { api, getToken } from '../api';
import { meQuery, type Me } from './queries';
import { isUiLanguagePreference, loadUiTranslator, readStoredPreference, resolveUiLanguage, storeUiPreference, UI_LANGUAGE_STORAGE_KEY } from './uiLanguage';
import { updateWebPushLocale } from './webPush';

export { UI_LANGUAGE_STORAGE_KEY, resolveUiLanguage } from './uiLanguage';

export type Translator = ReturnType<typeof createTranslator>;
export const englishTranslator: Translator = createTranslator('en', englishMessages);

let activeTranslator: Translator = englishTranslator;
/** The currently loaded UI translator, for non-React stores such as resumable upload errors. */
export function currentTranslator(): Translator {
  return activeTranslator;
}

/** Render parsed catalog rich-text segments with renderer-owned indexed tag components. */
export function renderSegments(
  segments: readonly Segment[],
  tags: Readonly<Record<number, (children: ReactNode) => ReactNode>>,
): ReactNode {
  return segments.map((segment, index) => {
    if (segment.type === 'text') return <Fragment key={index}>{segment.text}</Fragment>;
    const children = renderSegments(segment.children, tags);
    const render = tags[segment.index];
    return <Fragment key={index}>{render ? render(children) : children}</Fragment>;
  });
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
  const [systemLanguage, setSystemLanguage] = useState(() => resolveUiLanguage('system'));
  const resolved = preference === 'system' ? systemLanguage : preference;
  const [translatorState, setTranslatorState] = useState<{ language: UiLanguage; translator: Translator }>({
    language: 'en',
    translator: englishTranslator,
  });

  const me = useQuery({ ...meQuery(), enabled: !!getToken() });
  const serverUiLanguage = me.data ? me.data.preferences?.uiLanguage ?? 'system' : undefined;

  // Adopt the account language when it arrives (sign-in, or a change synced via preferences.changed).
  useLayoutEffect(() => {
    if (serverUiLanguage === undefined) return;
    const next = isUiLanguagePreference(serverUiLanguage) ? serverUiLanguage : 'system';
    setPreferenceState((cur) => (next !== cur ? next : cur));
  }, [serverUiLanguage]);

  useLayoutEffect(() => {
    storeUiPreference(preference);
    document.documentElement.lang = resolved;
  }, [preference, resolved]);

  useEffect(() => {
    if (getToken()) void updateWebPushLocale(resolved);
  }, [resolved, me.data?.id]);

  useEffect(() => {
    const onLanguageChange = () => setSystemLanguage(resolveUiLanguage('system'));
    window.addEventListener('languagechange', onLanguageChange);
    return () => window.removeEventListener('languagechange', onLanguageChange);
  }, []);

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

  useEffect(() => {
    activeTranslator = translatorState.translator;
  }, [translatorState.translator]);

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
        // Release the boot gate even if the catalog cannot be fetched.
        if (active) setTranslatorState({ language: resolved, translator: englishTranslator });
      });
    return () => {
      active = false;
    };
  }, [resolved]);

  const setPreference = (next: UiLanguagePreference) => {
    storeUiPreference(next);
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

export const useI18n = useLocale;
