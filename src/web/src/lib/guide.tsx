import { rightSlot, useRightSlot } from './rightSlot';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/** Where the guide opens: a question to start from, an article it holds as context, or a conversation to continue. */
export interface GuideAt {
  /** A question a new conversation starts from (a Help center search hands its words over). */
  query?: string | null;
  /** An article's slug, held as a new conversation's context ("Ask the guide about this"). */
  article?: string | null;
  /** The conversation to show (◷ past conversations), or null for a new one. */
  askSession?: string | null;
}

export interface GuideState {
  open: boolean;
  /** The question a new conversation starts from, when the guide was opened with one. */
  query: string | null;
  /** The article a new conversation holds as its chip, when one was handed over. */
  article: string | null;
  /** The conversation the panel shows, or null for a new question. Kept while the panel is closed. */
  askSession: string | null;
  /** Counts the new conversations started, so each one starts from a clean composer. */
  draft: number;
  /** The panel lists past conversations (◷) instead. */
  history: boolean;
}

export interface GuideApi extends GuideState {
  /** Whether there is a guide to open: signed in, on a server that answers it (lib/guideSwitch). Every entrance to
   *  the guide is drawn only when it is. */
  available: boolean;
  /**
   * Open the panel — on a question (`query`), holding an article (`article`), or on a conversation (`askSession`,
   * null for a new one). With nothing named the panel opens where it was left.
   */
  openGuide: (at?: GuideAt) => void;
  toggleGuide: () => void;
  closeGuide: () => void;
  /** ＋: a new conversation, holding nothing handed over before. */
  newConversation: () => void;
  /** Show this conversation (the one just asked, or one picked from the past ones). */
  setGuideSession: (sessionId: string) => void;
  /** ◷: list the past conversations, or go back to the current one. */
  showHistory: (shown: boolean) => void;
}

const CLOSED: GuideState = { open: false, query: null, article: null, askSession: null, draft: 0, history: false };
const noop = () => {};

/** Outside a provider (a share page, a component test) there is no guide: the panel is closed and asks do nothing. */
const GuideCtx = createContext<GuideApi>({
  ...CLOSED,
  available: false,
  openGuide: noop,
  toggleGuide: noop,
  closeGuide: noop,
  newConversation: noop,
  setGuideSession: noop,
  showHistory: noop,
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
      // A session named continues that one; a question or an article handed over, or null, starts a new one.
      if (at?.askSession) return { ...prev, askSession: at.askSession, history: false };
      if (at && (at.askSession === null || at.query || at.article)) {
        return { ...prev, query: at.query ?? null, article: at.article ?? null, askSession: null, draft: prev.draft + 1, history: false };
      }
      return prev;
    });
  }, [enabled]);

  const closeGuide = useCallback(() => { if (openRef.current) rightSlot.back(); }, []);
  const toggleGuide = useCallback(() => {
    if (openRef.current) closeGuide();
    else openGuide();
  }, [closeGuide, openGuide]);
  useEffect(() => () => rightSlot.release('guide'), [enabled]);
  const newConversation = useCallback(
    () => setState((prev) => ({ ...prev, query: null, article: null, askSession: null, draft: prev.draft + 1, history: false })),
    [],
  );
  const setGuideSession = useCallback((askSession: string) => setState((prev) => ({ ...prev, askSession, history: false })), []);
  const showHistory = useCallback((history: boolean) => setState((prev) => ({ ...prev, history })), []);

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
    () => ({ ...state, available: enabled, open, openGuide, toggleGuide, closeGuide, newConversation, setGuideSession, showHistory }),
    [state, enabled, open, openGuide, toggleGuide, closeGuide, newConversation, setGuideSession, showHistory],
  );
  return <GuideCtx.Provider value={api}>{children}</GuideCtx.Provider>;
}
