import { rightSlot, useRightSlot } from './rightSlot';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { GUIDE_EVENT, type OpenGuide } from './guide/openGuide';

export type { OpenGuide } from './guide/openGuide';

/** Where the guide opens: a question to start from, an article it holds as context, or a conversation to continue. */
export type GuideAt = OpenGuide;

export interface GuideState {
  open: boolean;
  /** The question a new conversation starts from, when the guide was opened with one. */
  query: string | null;
  /** The article a new conversation holds as its chip, when one was handed over. */
  article: string | null;
  /** The conversation the panel shows, or null for a new question. Kept while the panel is closed. */
  askSession: string | null;
}

export interface GuideApi extends GuideState {
  /**
   * Open the panel — on a question (`query`), holding an article (`article`), or on a conversation (`askSession`,
   * null for a new one). With nothing named the panel opens where it was left.
   */
  openGuide: (at?: GuideAt) => void;
  toggleGuide: () => void;
  closeGuide: () => void;
  /** Show this conversation, or null to start a new question. */
  setGuideSession: (sessionId: string | null) => void;
}

const CLOSED: GuideState = { open: false, query: null, article: null, askSession: null };
const noop = () => {};

/** Outside a provider (a share page, a component test) the panel is closed and asks do nothing. */
const GuideCtx = createContext<GuideApi>({
  ...CLOSED,
  openGuide: noop,
  toggleGuide: noop,
  closeGuide: noop,
  setGuideSession: noop,
});

export const useGuide = (): GuideApi => useContext(GuideCtx);

/** Something drawn over the page that takes Esc for itself. */
const OVERLAY = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"], [role="listbox"]';

/**
 * The guide's state for every signed-in page (board docs/mocks/guide-in-ask 04 ④): its panel docks at the right in
 * the same slot as the help drawer, so the two never cover each other — one opens over the other and closing it
 * comes back. Esc closes the panel; the ✦ button in the sidebar's foot opens and closes it.
 */
export function GuideProvider({ enabled = true, children }: { enabled?: boolean; children: ReactNode }) {
  const [state, setState] = useState<GuideState>(CLOSED);
  const { top } = useRightSlot();
  const open = enabled && top?.id === 'guide';
  const openRef = useRef(open);
  openRef.current = open;

  const openGuide = useCallback((at?: GuideAt) => {
    if (!enabled) return;
    rightSlot.open({ id: 'guide', backLabel: 'Guide', onEvict: noop }, 'push');
    setState((prev) => {
      if (!at) return prev;
      // A question or an article handed over starts a new conversation; a session named continues that one.
      if (at.askSession !== undefined) return { ...prev, askSession: at.askSession };
      if (at.query || at.article) {
        return { ...prev, query: at.query ?? null, article: at.article ?? null, askSession: null };
      }
      return prev;
    });
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const onOpen = (event: Event) => openGuide((event as CustomEvent<OpenGuide | null>).detail ?? undefined);
    window.addEventListener(GUIDE_EVENT, onOpen);
    return () => window.removeEventListener(GUIDE_EVENT, onOpen);
  }, [openGuide, enabled]);
  const closeGuide = useCallback(() => { if (openRef.current) rightSlot.back(); }, []);
  const toggleGuide = useCallback(() => {
    if (openRef.current) closeGuide();
    else openGuide();
  }, [closeGuide, openGuide]);
  useEffect(() => () => rightSlot.release('guide'), [enabled]);
  const setGuideSession = useCallback((askSession: string | null) => setState((prev) => ({ ...prev, askSession })), []);

  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return;
      if (!openRef.current || document.querySelector(OVERLAY)) return;
      event.preventDefault();
      closeGuide();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [closeGuide, enabled]);

  // Signing out closes it; signed out it stays closed.
  useEffect(() => {
    if (!enabled) setState(CLOSED);
  }, [enabled]);

  const api = useMemo<GuideApi>(
    () => ({ ...state, open, openGuide, toggleGuide, closeGuide, setGuideSession }),
    [state, open, openGuide, toggleGuide, closeGuide, setGuideSession],
  );
  return <GuideCtx.Provider value={api}>{children}</GuideCtx.Provider>;
}
