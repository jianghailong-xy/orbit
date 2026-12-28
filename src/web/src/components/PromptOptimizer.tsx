import { useCallback, useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  isTranslationLanguage,
  PROMPT_OPTIMIZER_DAILY_LIMIT_CODE,
  t as englishT,
  translationLanguageName,
  type PromptOptimization,
  type PromptOptimizationContextUsed,
  type PromptOptimizationRequest,
} from '@orbit/shared';
import { ApiError, optimizeGuestPrompt, optimizePrompt, type OptimizedSend } from '../api';
import { renderSegments, useLocale, type Translator } from '../lib/locale';
import { meQuery } from '../lib/queries';
import { translationLanguageOf } from '../lib/translation';
import { showToast } from '../lib/toastStore';

/**
 * The composer's prompt optimizer (docs/prompt-optimizer-design.md, board
 * docs/mocks/prompt-optimizer/01-board.png, frames 2–6): ✦ Optimize beside Send, a suggestion card above
 * the composer, and nothing in the box changes until the owner presses Use or Edit, then use.
 */

/** A guest's ✦ Optimize target: calls `POST /guest-sessions/:id/prompt-optimizations` (project 3504qZwKVUy7ccEQYo3HR). */
export interface GuestPromptOptimizerTarget {
  guestSessionId: string;
  onInserted: (inserted: OptimizedInsert | null) => void;
  /** Called when the guest door answers 404 (removed, left, Trash): closes the card and flips the page. */
  onGone: () => void;
}

/** Where a draft's context comes from: a session supplies its own; a new draft names its workspace; a guest calls the guest door. */
export type PromptOptimizerTarget =
  | (Omit<PromptOptimizationRequest, 'draft'> & {
      /** What Use just put in the box, or null when the owner's own text is back (Undo). The send compares
       *  against it (D2): unedited, it goes as optimizedSendOf says. */
      onInserted: (inserted: OptimizedInsert | null) => void;
    })
  | GuestPromptOptimizerTarget;

const isGuestTarget = (t: PromptOptimizerTarget): t is GuestPromptOptimizerTarget => 'guestSessionId' in t;

export const PROMPT_OPTIMIZER_DAILY_LIMIT_FALLBACK = englishT('sessions.optimizerDailyLimit');

/** What Use put in the box: the owner-language reading copy with the optimizer's agent-language prompt as
 *  its translation when Translation is on (D2), or the prompt alone. */
export interface OptimizedInsert {
  text: string;
  translation?: string;
}

/** The body fields a send of the unedited inserted text carries: its ready translation, or "send as written". */
export const optimizedSendOf = (inserted: OptimizedInsert): OptimizedSend =>
  inserted.translation !== undefined ? { optimizedTranslation: inserted.translation } : { skipTranslation: true };

/** D2: with Translation on the box gets the owner's language, and the agent the optimizer's own prompt. */
const insertOf = (result: PromptOptimization): OptimizedInsert =>
  result.gloss ? { text: result.gloss, translation: result.text } : { text: result.text };

type OptimizerState =
  | { kind: 'idle' }
  | { kind: 'busy'; draft: string }
  | { kind: 'card'; draft: string; result: PromptOptimization; flipped: boolean }
  /** `message` is the server's own sentence, empty when its 429 carries none. */
  | { kind: 'limited'; draft: string; message: string }
  | { kind: 'failed'; draft: string };

export const OPTIMIZE_SHORTCUT = /Mac|iPhone|iPad/.test(typeof navigator === 'undefined' ? '' : navigator.platform)
  ? '⌘⇧O'
  : 'Ctrl⇧O';

/** A draft the optimizer has nothing to do with: only a `/command`. */
const onlyCommand = (draft: string): boolean => /^\/\S*$/.test(draft);

function usedLabel(used: PromptOptimizationContextUsed, t: Translator['t']): string {
  switch (used.kind) {
    case 'TURNS':
      return t('sessions.optimizerSourceTurns', { count: used.count });
    case 'RECAP':
      return t('sessions.optimizerSourceRecap');
    case 'PROJECT':
      return t('sessions.optimizerSourceProject', { title: used.title });
    case 'WIKI':
      return t('sessions.optimizerSourceWiki', { count: used.count });
    case 'WORKSPACE':
      return t('sessions.optimizerSourceWorkspace', { name: used.name });
  }
}

/** A language's name in the UI language, or its own code when this client does not know it. */
const languageName = (language: string, t: Translator['t']): string =>
  isTranslationLanguage(language) ? translationLanguageName(language, t) : language;

export function usePromptOptimizer({
  target,
  text,
  setText,
  taRef,
  shellMode,
  disabled,
  resetKey,
}: {
  target: PromptOptimizerTarget | undefined;
  text: string;
  setText: (text: string) => void;
  taRef: RefObject<HTMLTextAreaElement | null>;
  shellMode: boolean;
  disabled: boolean;
  /** The conversation the composer is on: a new one drops whatever the old one was showing. */
  resetKey: string | null;
}) {
  const { t } = useLocale();
  const me = useQuery(meQuery());
  const on = !!target && me.data?.promptOptimizerAvailable === true && me.data?.preferences?.promptOptimizer !== false;
  const [state, setState] = useState<OptimizerState>({ kind: 'idle' });
  // The press now in flight; a cancel or a newer press makes its answer nobody's.
  const inFlight = useRef<AbortController | null>(null);
  // What Use replaced, while the box still holds what it put there (⌘Z and the toast's Undo).
  const undo = useRef<{ previous: string; inserted: string } | null>(null);
  // The box's text when its card was last used or dismissed: Tab has had its go at that draft, so
  // until it changes Tab moves focus again (Tab, Esc, Tab reaches the toolbar).
  const spent = useRef<string | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const targetRef = useRef(target);
  targetRef.current = target;

  const cancel = useCallback(() => {
    inFlight.current?.abort();
    inFlight.current = null;
  }, []);
  useEffect(() => {
    cancel();
    undo.current = null;
    spent.current = null;
    setState({ kind: 'idle' });
  }, [resetKey, cancel]);
  useEffect(() => cancel, [cancel]);

  const trimmed = text.trim();
  // A send empties the box: the card (or the press still under way) was about the draft that just went.
  const hadDraft = useRef(trimmed !== '');
  useEffect(() => {
    const had = hadDraft.current;
    hadDraft.current = trimmed !== '';
    if (!had || trimmed !== '') return;
    cancel();
    setState((s) => (s.kind === 'idle' ? s : { kind: 'idle' }));
  }, [trimmed, cancel]);
  const busy = state.kind === 'busy';
  // The button keeps its slot whenever the optimizer is on, so the toolbar never shifts as the
  // draft fills or empties: it is only disabled when there is nothing it can do.
  const isGuest = !!target && isGuestTarget(target);
  const buttonShown = on && !disabled;
  const buttonEnabled = buttonShown && (busy || (trimmed !== '' && !shellMode && (isGuest || !onlyCommand(trimmed))));
  // A bare Tab in the box optimizes: ✦ could take this draft, no card is open, none is under way, and
  // Tab has not had its go at this exact text (`spent`). Otherwise Tab moves focus as it always has.
  const tabOptimizes = buttonEnabled && !busy && state.kind !== 'card' && text !== spent.current;

  const start = useCallback(() => {
    const t = targetRef.current;
    const draft = textRef.current.trim();
    if (!t || !draft) return;
    cancel();
    const controller = new AbortController();
    inFlight.current = controller;
    setState({ kind: 'busy', draft });
    const request = isGuestTarget(t)
      ? optimizeGuestPrompt(t.guestSessionId, { draft }, controller.signal)
      : (() => {
          const { onInserted: _onInserted, ...where } = t;
          return optimizePrompt({ draft, ...where }, controller.signal);
        })();
    request.then(
      (result) => {
        if (inFlight.current !== controller) return;
        inFlight.current = null;
        setState({ kind: 'card', draft, result, flipped: false });
      },
      (err: unknown) => {
        if (inFlight.current !== controller) return;
        inFlight.current = null;
        if (isGuestTarget(t) && err instanceof ApiError && err.status === 404) {
          setState({ kind: 'idle' });
          t.onGone();
          return;
        }
        if (err instanceof ApiError && (err.code === PROMPT_OPTIMIZER_DAILY_LIMIT_CODE || err.status === 429)) {
          setState({ kind: 'limited', draft, message: err.message.trim() });
          return;
        }
        setState({ kind: 'failed', draft });
      },
    );
  }, [cancel]);

  /** The button and the shortcut: optimize, or cancel the one under way. */
  const press = useCallback(() => {
    if (inFlight.current) {
      cancel();
      setState({ kind: 'idle' });
      return;
    }
    start();
  }, [cancel, start]);

  const dismiss = useCallback(() => {
    spent.current = textRef.current;
    setState({ kind: 'idle' });
  }, []);

  const restore = useCallback(() => {
    const held = undo.current;
    if (!held || textRef.current !== held.inserted) return false;
    undo.current = null;
    setText(held.previous);
    targetRef.current?.onInserted(null);
    setTimeout(() => taRef.current?.focus(), 0);
    return true;
  }, [setText, taRef]);

  const use = useCallback(
    (edit: boolean) => {
      if (state.kind !== 'card') return;
      const insert = insertOf(state.result);
      const inserted = insert.text;
      undo.current = { previous: textRef.current, inserted };
      spent.current = inserted;
      setText(inserted);
      targetRef.current?.onInserted(insert);
      setState({ kind: 'idle' });
      showToast({
        message: t('sessions.optimizerReplaced'),
        tone: 'neutral',
        icon: 'undo',
        key: 'prompt-optimizer-use',
        action: { label: t('sessions.optimizerUndo'), ariaLabel: t('sessions.optimizerUndoLabel'), onClick: () => void restore() },
      });
      setTimeout(() => {
        const ta = taRef.current;
        if (!ta) return;
        ta.focus();
        if (edit) ta.selectionStart = ta.selectionEnd = ta.value.length;
      }, 0);
    },
    [state, setText, restore, taRef, t],
  );

  /** The composer box's keys, read before its own: the shortcut, ⌘Z after Use, Tab and Esc on the card.
   *  True when the key was the optimizer's. */
  const onKeyDown = (e: ReactKeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (e.nativeEvent.isComposing) return false;
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.shiftKey && !e.altKey && (e.code === 'KeyO' || e.key.toLowerCase() === 'o')) {
      if (!buttonEnabled) return false;
      e.preventDefault();
      press();
      return true;
    }
    if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'z' && undo.current) {
      if (textRef.current !== undo.current.inserted) {
        undo.current = null;
        return false;
      }
      e.preventDefault();
      restore();
      return true;
    }
    // Tab is the optimizer's key in the box: on a draft it optimizes, and on the card it is Use, as it
    // takes a reply suggestion. A menu open above has already had the key; on the card's own buttons,
    // while a press is under way, and on a spent draft, Tab moves focus.
    if (e.key === 'Tab' && !mod && !e.shiftKey && !e.altKey) {
      if (state.kind === 'card') {
        e.preventDefault();
        use(false);
        return true;
      }
      if (tabOptimizes) {
        e.preventDefault();
        start();
        return true;
      }
    }
    if (e.key === 'Escape' && (state.kind === 'card' || state.kind === 'failed' || state.kind === 'limited')) {
      e.preventDefault();
      e.stopPropagation();
      dismiss();
      return true;
    }
    return false;
  };

  const language = translationLanguageOf(me.data);
  return {
    on,
    state,
    busy,
    buttonShown,
    buttonEnabled,
    tabOptimizes,
    press,
    onKeyDown,
    card:
      state.kind === 'card' || state.kind === 'failed' || state.kind === 'limited' ? (
        <PromptOptimizerCard
          state={state}
          earlier={state.draft !== trimmed}
          glossLanguage={translationLanguageName(language, t)}
          onUse={() => use(false)}
          onEditUse={() => use(true)}
          onTryAgain={start}
          onDismiss={dismiss}
          onFlip={() => setState((s) => (s.kind === 'card' ? { ...s, flipped: !s.flipped } : s))}
        />
      ) : null,
  };
}

/** Frame 4 (the suggestion) and frame 6 (the failure), above the composer. */
function PromptOptimizerCard({
  state,
  earlier,
  glossLanguage,
  onUse,
  onEditUse,
  onTryAgain,
  onDismiss,
  onFlip,
}: {
  state: Extract<OptimizerState, { kind: 'card' } | { kind: 'failed' } | { kind: 'limited' }>;
  earlier: boolean;
  glossLanguage: string;
  onUse: () => void;
  onEditUse: () => void;
  onTryAgain: () => void;
  onDismiss: () => void;
  onFlip: () => void;
}) {
  const { t, segments } = useLocale();
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onDismiss();
    }
  };
  if (state.kind === 'limited') {
    return (
      <div className="composer-optimize-failed" role="alert" onKeyDown={onKeyDown}>
        <span>{state.message || t('sessions.optimizerDailyLimit')}</span>
        <button type="button" className="composer-optimized-close" aria-label={t('common.dismiss')} onClick={onDismiss}>
          ×
        </button>
      </div>
    );
  }
  if (state.kind === 'failed') {
    return (
      <div className="composer-optimize-failed" role="alert" onKeyDown={onKeyDown}>
        <span>{t('sessions.optimizerFailed')}</span>
        <button type="button" className="composer-optimize-link" onClick={onTryAgain}>
          {t('sessions.optimizerTryAgain')}
        </button>
        <button type="button" className="composer-optimized-close" aria-label={t('common.dismiss')} onClick={onDismiss}>
          ×
        </button>
      </div>
    );
  }
  // D2: with a reading copy (Translation on) the card opens in the owner's language, as Use inserts it;
  // the link flips to the prompt the agent receives.
  const { result, flipped } = state;
  const glossShown = !flipped && !!result.gloss;
  return (
    <div className="composer-optimized" role="region" aria-label={t('sessions.optimizerCardTitle')} onKeyDown={onKeyDown}>
      <div className="composer-optimized-head">
        <span className="composer-optimized-title">✦ {t('sessions.optimizerCardTitle')}</span>
        {earlier && <span className="composer-optimized-earlier">{t('sessions.optimizerBasedOnEarlier')}</span>}
        {result.gloss && (
          <button type="button" className="composer-optimize-link" onClick={onFlip}>
            {t('sessions.optimizerShowIn', { language: glossShown ? languageName(result.language, t) : glossLanguage })}
          </button>
        )}
        <button type="button" className="composer-optimized-close" aria-label={t('common.dismiss')} onClick={onDismiss}>
          ×
        </button>
      </div>
      <div className="composer-optimized-text">
        {glossShown
          ? result.gloss
          : result.segments.map((segment, i) =>
              segment.added ? (
                <mark key={i} className="composer-optimized-added">
                  {segment.text}
                </mark>
              ) : (
                <span key={i}>{segment.text}</span>
              ),
            )}
      </div>
      {result.contextUsed.length > 0 && (
        <div className="composer-optimized-used">
          <span className="composer-optimized-used-label">{t('sessions.optimizerUsed')}</span>
          {result.contextUsed.map((used, i) => (
            <span key={i} className="composer-optimized-chip">
              {usedLabel(used, t)}
            </span>
          ))}
        </div>
      )}
      {result.gloss && (
        <div className="composer-optimized-agent-note">
          {t('sessions.optimizerAgentReceives', { language: languageName(result.language, t) })}
        </div>
      )}
      <div className="composer-optimized-actions">
        <button type="button" className="composer-optimized-use" aria-keyshortcuts="Tab" onClick={onUse}>
          {t('sessions.optimizerUse')}
          <kbd className="composer-optimized-key" aria-hidden="true">
            Tab
          </kbd>
        </button>
        <button type="button" className="composer-optimized-edit" onClick={onEditUse}>
          {t('sessions.optimizerEditThenUse')}
        </button>
        <button type="button" className="composer-optimized-retry" onClick={onTryAgain}>
          {t('sessions.optimizerTryAgain')}
        </button>
        <span className="composer-optimized-hint">
          {renderSegments(segments('sessions.optimizerKeysHint'), {
            0: (children) => <span className="composer-optimized-tab-hint">{children}</span>,
          })}
        </span>
      </div>
    </div>
  );
}
