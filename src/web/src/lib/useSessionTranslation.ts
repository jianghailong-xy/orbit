import { useMemo, useRef, type Dispatch, type SetStateAction } from 'react';
import type { ApprovalTranslation, TranslationActionResponse } from '@orbit/shared';
import {
  cancelQueuedTurn,
  retryReplyTranslation,
  retryTurnTranslation,
  sendTurnAsWritten,
  type ApprovalInfo,
} from '../api';
import type { TranslationActions } from '../components/TranslationParts';
import type { Me } from './queries';
import { useQuestionTranslations } from './questionTranslations';
import { useToast } from './toast';
import { agentLanguageOf, bilingualOn, translationOn } from './translation';
import type { QueuedTurn } from './useSessionStream';

/**
 * Settings › Translation wiring for any live session conversation (the session page and the
 * embedded chat panel alike): account preferences (`on`, `bilingual`, `agentLanguage`), the
 * retry/send-as-written/cancel doors for held messages and failed replies, and the session's
 * answered-question translations.
 */
export function useSessionTranslation({
  sessionId,
  me,
  approvals,
  queued,
  setQueued,
  onRestoreUndelivered,
}: {
  sessionId: string | null;
  me: Me | undefined;
  approvals: readonly ApprovalInfo[];
  queued: readonly QueuedTurn[];
  setQueued: Dispatch<SetStateAction<QueuedTurn[]>>;
  onRestoreUndelivered?: (
    text: string,
    attachments?: readonly { id: string; mime?: string; mimeType?: string; name?: string }[],
  ) => void;
}): {
  translationActions: TranslationActions;
  questionTranslations: ReadonlyMap<string, ApprovalTranslation>;
} {
  const message = useToast();
  const translationIsOn = translationOn(me);
  const translationBilingual = bilingualOn(me);
  const translationAgentLanguage = agentLanguageOf(me);
  const questionTranslations = useQuestionTranslations(sessionId, approvals, translationIsOn);
  const restoreRef = useRef(onRestoreUndelivered);
  restoreRef.current = onRestoreUndelivered;

  const translationActions = useMemo<TranslationActions>(() => {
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

  return { translationActions, questionTranslations };
}
