import { useSyncExternalStore } from 'react';
import { useQuery } from '@tanstack/react-query';
import { DEFAULT_HELP_LANGUAGE, isHelpLanguage, type HelpLanguage } from '@orbit/shared';
import { getToken } from '../../api';
import { useLocale } from '../locale';
import { meQuery } from '../queries';

/**
 * The language the help articles are read in (docs/help/<language>): chosen in the help center with the picker,
 * remembered in this browser, so it holds across visits and every help view — the /help pages and the drawer.
 * English is the library's own language; the others ship as translated copies beside it.
 */

/** Where the choice is kept, in this browser. */
export const HELP_LANGUAGE_KEY = 'orbit.help.language';

const listeners = new Set<() => void>();

/** The language this browser chose, or null when it never did: read every time, so clearing storage is a reset. */
function read(): HelpLanguage | null {
  try {
    const stored = localStorage.getItem(HELP_LANGUAGE_KEY);
    return isHelpLanguage(stored) ? stored : null;
  } catch {
    // A browser that refuses storage has no memory.
    return null;
  }
}

/** Chooses the language for every help view, and remembers it in this browser. */
export function setHelpLanguage(language: HelpLanguage): void {
  try {
    localStorage.setItem(HELP_LANGUAGE_KEY, language);
  } catch {
    // See read().
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function useStoredHelpLanguage(): HelpLanguage | null {
  return useSyncExternalStore(subscribe, read, () => null);
}

/**
 * Resolve the Help Center language in priority order:
 *   1. explicit Help picker (`orbit.help.language`);
 *   2. resolved `uiLanguage` (if supported by the help library);
 *   3. `preferences.translationLanguage` (if supported by the help library);
 *   4. `'en'` (`DEFAULT_HELP_LANGUAGE`).
 */
export function resolveHelpLanguage(input: {
  stored: unknown;
  uiLanguage: unknown;
  translationLanguage: unknown;
}): HelpLanguage {
  if (isHelpLanguage(input.stored)) return input.stored;
  if (isHelpLanguage(input.uiLanguage)) return input.uiLanguage;
  if (isHelpLanguage(input.translationLanguage)) return input.translationLanguage;
  return DEFAULT_HELP_LANGUAGE;
}

/**
 * The language articles are read in: explicit Help picker -> resolved `uiLanguage` (if supported) ->
 * signed-in account's `preferences.translationLanguage` (if supported) -> `'en'`.
 */
export function useHelpLanguage(): { language: HelpLanguage; setLanguage: (language: HelpLanguage) => void } {
  const stored = useStoredHelpLanguage();
  const { resolved: uiLanguage } = useLocale();
  const signedIn = !!getToken();
  const me = useQuery({ ...meQuery(), enabled: signedIn });
  const preferred = me.data?.preferences?.translationLanguage;
  const language = resolveHelpLanguage({ stored, uiLanguage, translationLanguage: preferred });
  return { language, setLanguage: setHelpLanguage };
}
