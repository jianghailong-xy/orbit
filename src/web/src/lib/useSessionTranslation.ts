import { useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import type { TranslationActionResponse } from '@orbit/shared';
import {
  cancelQueuedTurn,
  retryReplyTranslation,
  retryTurnTranslation,
  sendTurnAsWritten,
} from '../api';
import type { TranslationActions } from '../components/TranslationParts';
import type { Me } from './queries';
import { useToast } from './toast';
import { agentLanguageOf, bilingualOn, translationOn } from './translation';
import type { QueuedTurn } from './useSessionStream';

/**
 * Merge an optimistic queued turn from a send/resume receipt into the live queue, without
 * overwriting a row whose translation already settled via SSE before the POST returned.
 */
export function mergeQueuedTurn(current: readonly QueuedTurn[], item: QueuedTurn): QueuedTurn[] {
  if (!current.some((turn) => turn.turnId === item.turnId)) return [...current, item];
  return current.map((turn) => {
    if (turn.turnId !== item.turnId) return turn;
    if (
      item.translation?.state === 'TRANSLATING' &&
      turn.translation &&
      turn.translation.state !== 'TRANSLATING'
    ) {
      return turn;
    }
    return { ...turn, ...item };
  });
}

/**
 * Settings › Translation wiring for any live session conversation (the session page and the
 * embedded chat panel alike): account preferences (`on`, `bilingual`, `agentLanguage`) and the
 * retry/send-as-written/cancel doors for held messages and failed replies.
 */
export function useSessionTranslation({
  sessionId,
  me,
  queued,
  setQueued,
  onRestoreUndelivered,
}: {
  sessionId: string | null;
  me: Me | undefined;
  queued: readonly QueuedTurn[];
  setQueued: Dispatch<SetStateAction<QueuedTurn[]>>;
  onRestoreUndelivered?: (
    text: string,
    attachments?: readonly { id: string; mime?: string; mimeType?: string; name?: string }[],
  ) => void;
}): TranslationActions {
  const message = useToast();
  const translationIsOn = translationOn(me);
  const translationBilingual = bilingualOn(me);
  const translationAgentLanguage = agentLanguageOf(me);
  const restoreRef = useRef(onRestoreUndelivered);
  restoreRef.current = onRestoreUndelivered;

  return useMemo<TranslationActions>(() => {
    const settle = (res: TranslationActionResponse) =>
      setQueued((current) =>
        current.map((turn) => (turn.turnId === res.turnId ? { ...turn, translation: res.translation } : turn)),
      );
    const failed = (what: string) => (e: unknown) =>
      message.error(what, e instanceof Error ? e.message : undefined);
    return {
      on: translationIsOn,
      bilingual: translationBilingual,
      agentLanguage: translationAgentLanguage,
      retryTurn: (turnId) =>
        sessionId
          ? retryTurnTranslation(sessionId, turnId).then(settle, failed("Couldn't retry the translation"))
          : Promise.resolve(),
      sendAsWritten: (turnId) =>
        sessionId
          ? sendTurnAsWritten(sessionId, turnId).then(settle, failed("Couldn't send the message"))
          : Promise.resolve(),
      // Withdraw a message held because its translation failed: gone from the conversation, and what
      // the owner wrote (not a translation) goes back into the composer, as a withdrawn queued message does.
      cancelTurn: (turnId) => {
        if (!sessionId) return Promise.resolve();
        const held = queued.find((turn) => turn.turnId === turnId);
        return cancelQueuedTurn(sessionId, turnId).then(() => {
          setQueued((current) => current.filter((turn) => turn.turnId !== turnId));
          const body = held ? (held.translation?.original ?? held.content) : '';
          restoreRef.current?.(held?.shell ? `!${body}` : body, held?.attachments);
        }, failed("Couldn't cancel the message"));
      },
      canCancelTurn: (turnId) => queued.some((turn) => turn.turnId === turnId && !turn.opening),
      retryReply: (seq) =>
        sessionId
          ? retryReplyTranslation(sessionId, seq).catch(failed("Couldn't retry the translation"))
          : Promise.resolve(),
    };
  }, [translationIsOn, translationBilingual, translationAgentLanguage, sessionId, queued, setQueued, message]);
}
