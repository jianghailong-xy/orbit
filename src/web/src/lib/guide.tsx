import { QueryClientContext } from '@tanstack/react-query';
import type { GuideFailure } from '@orbit/shared';
import { createHelpAsk } from './help/helpAsk';
import { useLocale } from './locale';
import { rightSlot, useRightSlot } from './rightSlot';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

/** Where the guide opens: a question to start from, an article it holds as context, or a conversation to continue. */
export interface GuideAt {
  /** A question a new conversation starts from (a Help center search hands its words over). */
  query?: string | null;
  /** An article's slug, held as a new conversation's context ("Ask the assistant about this"). */
  article?: string | null;
  /** The conversation to show (◷ past conversations), or null for a new one. */
  askSession?: string | null;
}

export interface GuideState {
  failure: GuideFailure | null;
  failureError: string | null;
  open: boolean;
  /** The question a new conversation starts from, when the guide was opened with one. */
  query: string | null;
  /** The article a new conversation holds as its chip, when one was handed over. */
  article: string | null;
  /** The conversation the panel shows, or null for a new question. Kept while the panel is closed. */
  askSession: string | null;
  /** Counts the new conversations started, so each one starts from a clean composer. */
  draft: number;
  /** Counts user-initiated openings and new-conversation resets, so focus runs once per opening rather than per portal mount. */
  openSeq: number;
  /** The panel lists past conversations (◷) instead. */
  history: boolean;
}

export interface GuideApi extends GuideState {
  /** The provider is on (signed in). Whether the server has a guide at all is `useGuideAvailable` (lib/guideSwitch),
   *  which every entrance reads. */
  enabled: boolean;
  /**
   * Open the panel — on a question (`query`), holding an article (`article`), or on a conversation (`askSession`,
   * null for a new one). With nothing named the panel opens where it was left.
   */
  openGuide: (at?: GuideAt) => void;
  explainFailure: (failure: GuideFailure) => void;
  toggleGuide: () => void;
  closeGuide: () => void;
  /** ＋: a new conversation, holding nothing handed over before. */
  newConversation: () => void;
  /** Show this conversation (the one just asked, or one picked from the past ones). */
  setGuideSession: (sessionId: string, opening?: { openSeq: number; draft: number }) => void;
  /** ◷: list the past conversations, or go back to the current one. */
  showHistory: (shown: boolean) => void;
}

const CLOSED: GuideState = { failure: null, failureError: null, open: false, query: null, article: null, askSession: null, draft: 0, openSeq: 0, history: false };
const noop = () => {};

/** Outside a provider (a share page, a component test) there is no guide: the panel is closed and asks do nothing. */
const GuideCtx = createContext<GuideApi>({
  ...CLOSED,
  enabled: false,
  openGuide: noop,
  explainFailure: noop,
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
  // Not useQueryClient: App is drawn signed out with no QueryClientProvider (App.loginNext.test.tsx), and there the
  // guide is disabled and refreshes nothing.
  const qc = useContext(QueryClientContext);
  const { t } = useLocale();
  const [state, setState] = useState<GuideState>(CLOSED);
  const { top } = useRightSlot();
  const open = enabled && top?.id === 'guide';
  const openRef = useRef(open);
  openRef.current = open;

  const openGuide = useCallback((at?: GuideAt) => {
    if (!enabled) return;
    rightSlot.open({ id: 'guide', backLabel: t('common.guideTitle'), onEvict: noop }, 'push');
    setState((prev) => {
      const openSeq = prev.openSeq + 1;
      // A session named continues that one; a question or an article handed over, or null, starts a new one.
      if (at?.askSession) return { ...CLOSED, openSeq, draft: prev.draft, askSession: at.askSession, history: false };
      if (at && (at.askSession === null || at.query || at.article)) {
        return { ...CLOSED, openSeq, query: at.query ?? null, article: at.article ?? null, askSession: null, draft: prev.draft + 1, history: false };
      }
      return { ...prev, openSeq };
    });
  }, [enabled, t]);

  const explainFailure = useCallback((failure: GuideFailure) => {
    if (!enabled) return;
    rightSlot.open({ id: 'guide', backLabel: t('common.guideTitle'), onEvict: noop }, 'push');
    setState(prev => ({ ...CLOSED, openSeq: prev.openSeq + 1, failure, draft: prev.draft + 1 }));
    void createHelpAsk({ surface: 'failure-card', failure, content: 'Why?' }).then(
      ({ id }) => {
        void qc?.invalidateQueries({ queryKey: ['help', 'ask', 'list'] });
        setState(prev => prev.failure === failure ? { ...prev, askSession: id } : prev);
      },
      // The server's own reason: viewing as another user is read-only, for one, and trying again cannot change that.
      (error: Error) => setState(prev => prev.failure === failure
        ? { ...prev, failureError: error.message || 'The explanation could not be loaded.' } : prev),
    );
  }, [enabled, qc, t]);

  const closeGuide = useCallback(() => { if (openRef.current) rightSlot.back(); }, []);
  const toggleGuide = useCallback(() => {
    if (openRef.current) closeGuide();
    else openGuide();
  }, [closeGuide, openGuide]);
  useEffect(() => () => rightSlot.release('guide'), [enabled]);
  const newConversation = useCallback(
    () => setState((prev) => ({ ...CLOSED, openSeq: prev.openSeq + 1, query: null, article: null, askSession: null, draft: prev.draft + 1, history: false })),
    [],
  );
  const setGuideSession = useCallback((askSession: string, opening?: { openSeq: number; draft: number }) => setState((prev) => {
    if (opening && (prev.openSeq !== opening.openSeq || prev.draft !== opening.draft || prev.askSession !== null)) return prev;
    return { ...CLOSED, openSeq: prev.openSeq, draft: prev.draft, askSession, history: false };
  }), []);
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
    () => ({ ...state, enabled, open, openGuide, explainFailure, toggleGuide, closeGuide, newConversation, setGuideSession, showHistory }),
    [state, enabled, open, openGuide, explainFailure, toggleGuide, closeGuide, newConversation, setGuideSession, showHistory],
  );
  return <GuideCtx.Provider value={api}>{children}</GuideCtx.Provider>;
}
