import { useLocale } from './locale';
import { rightSlot, useRightSlot } from './rightSlot';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/** Where the full help center lives; the drawer's ↗ and the account menu's Help center row open it. */
export const HELP_PATH = '/help';

/**
 * Any page can open the drawer without importing it: a `window` CustomEvent of this name whose detail is a
 * `HelpDrawerAt`.
 */
export const HELP_DRAWER_EVENT = 'orbit:help-drawer';

/** Where to open the drawer: an article by its slug, or null for the article list. Asking is the guide's (lib/guide). */
export interface HelpDrawerAt {
  slug?: string | null;
}

export interface HelpDrawerState {
  open: boolean;
  /** The article the drawer shows, or null for its list ("For this page"). */
  slug: string | null;
}

export interface HelpDrawerApi extends HelpDrawerState {
  /**
   * Open the drawer — on an article (`slug`) or, with nothing named, where it was left. A Learn more link calls
   * `openHelp({ slug })`.
   */
  openHelp: (at?: HelpDrawerAt) => void;
  toggleHelp: () => void;
  closeHelp: () => void;
}

const CLOSED: HelpDrawerState = { open: false, slug: null };
const noop = () => {};

/** Outside a provider (a share page, a component test) the drawer is closed and asks do nothing. */
const HelpDrawerCtx = createContext<HelpDrawerApi>({
  ...CLOSED,
  openHelp: noop,
  toggleHelp: noop,
  closeHelp: noop,
});

export const useHelpDrawer = (): HelpDrawerApi => useContext(HelpDrawerCtx);

/** Focus is somewhere text is typed: ? is a character there, not a shortcut. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable || target.closest('[contenteditable=""], [contenteditable="true"]')) return true;
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
}

/** Something drawn over the page that takes Esc for itself. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

/**
 * The help drawer's state for every signed-in page — the app's and Settings' — so it stays open across them, and its
 * keys: ? (Shift+/) opens and closes it except while typing, Esc closes it. The keys are read in the capture phase so
 * an Esc that closes the drawer is not also Settings' Esc, which leaves Settings.
 * The Help center is docs only (board docs/mocks/guide-in-ask 04): the Ask tab moved out into the guide's own panel.
 */
export function HelpDrawerProvider({ enabled = true, children }: { enabled?: boolean; children: ReactNode }) {
  const { t } = useLocale();
  const [state, setState] = useState<HelpDrawerState>(CLOSED);
  const { top } = useRightSlot();
  const open = enabled && top?.id === 'help';
  const openRef = useRef(open);
  openRef.current = open;

  const openHelp = useCallback((at?: HelpDrawerAt) => {
    if (!enabled) return;
    rightSlot.open({ id: 'help', backLabel: t('common.navHelpCenter'), onEvict: noop }, 'push');
    setState((prev) => {
      if (at?.slug) return { ...prev, slug: at.slug };
      if (at && 'slug' in at) return { ...prev, slug: null };
      return prev;
    });
  }, [enabled, t]);

  useEffect(() => {
    if (!enabled) return;
    const onOpen = (event: Event) => openHelp((event as CustomEvent<HelpDrawerAt | null>).detail ?? undefined);
    window.addEventListener(HELP_DRAWER_EVENT, onOpen);
    return () => window.removeEventListener(HELP_DRAWER_EVENT, onOpen);
  }, [openHelp, enabled]);
  const closeHelp = useCallback(() => { if (openRef.current) rightSlot.back(); }, []);
  const toggleHelp = useCallback(() => {
    if (openRef.current) closeHelp();
    else openHelp();
  }, [closeHelp, openHelp]);
  useEffect(() => () => rightSlot.release('help'), [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.key === '?' && !event.ctrlKey && !event.metaKey && !event.altKey) {
        if (isTypingTarget(event.target) || isTypingTarget(document.activeElement)) return;
        event.preventDefault();
        toggleHelp();
        return;
      }
      if (event.key === 'Escape') {
        if (!openRef.current || document.querySelector(OVERLAY)) return;
        event.preventDefault();
        closeHelp();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [toggleHelp, closeHelp, enabled]);

  // Signing out closes it; signed out it stays closed.
  useEffect(() => {
    if (!enabled) setState(CLOSED);
  }, [enabled]);

  const api = useMemo<HelpDrawerApi>(
    () => ({ ...state, open, openHelp, toggleHelp, closeHelp }),
    [state, open, openHelp, toggleHelp, closeHelp],
  );
  return <HelpDrawerCtx.Provider value={api}>{children}</HelpDrawerCtx.Provider>;
}
