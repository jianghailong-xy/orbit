import { useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { RollbackOutlined } from '@ant-design/icons';
import type { SessionReplyCard as Card } from '@orbit/shared';
import { routeId } from '../lib/idCodec';
import { useLocale } from '../lib/locale';
import { sessionMessageTitle } from '../lib/sessionMessage';
import { SESSION_REPLY_OUTCOME_KEY } from '../lib/sessionRequest';
import { sessionRecordHref } from '../lib/transcriptDeepLink';
import { AppLink } from './AppLink';
import { useTallBody } from './SessionMessageCard';
import { ExportCtx, MD, REVEAL_EVENT, relTime } from './Transcript';

/**
 * The outcomes of this session's own requests, handed back to it (docs/session-request-reply-contract.md
 * §4.2) — drawn as reply cards rather than as the owner's bubble, because nobody typed the turn: the
 * platform opened it to say what each request came to. One card per outcome the turn carried, from the
 * snapshot the control plane recorded beside the echo (`sessionReplies`, lib/sessionRequest), each
 * naming the session that was asked and opening the request where it sits in that session's
 * transcript. Read-only: there is nothing here for the owner to answer.
 *
 * The native card (OrbitKit `SessionReplyCardView`) says the same words by the same catalog keys, and
 * `SessionRequestCopyParityTests.swift` reads this file and lib/sessionRequest.ts to hold it to them.
 */
export function SessionReplyCards({
  cards,
  seq,
  ts,
  queued,
}: {
  cards: readonly Card[];
  seq?: number;
  ts?: string;
  /** The queue's status line, while a reply turn waits to be delivered. */
  queued?: ReactNode;
}) {
  return (
    <div className="src-wrap" data-seq={seq} data-orbit-round>
      {cards.map((card) => <SessionReplyCard key={card.requestId} card={card} ts={ts} />)}
      {queued}
    </div>
  );
}

export function SessionReplyCard({ card, ts }: { card: Card; ts?: string }) {
  const { t } = useLocale();
  // A long reply folds as a long message does (SessionMessageCard, docs/mocks/session-message-clamp):
  // its first lines and "Show more"; an export, read on paper, gets it whole.
  const exporting = useContext(ExportCtx) != null;
  const [expanded, setExpanded] = useState(false);
  const bodyRef = useRef<HTMLDivElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const tall = useTallBody(bodyRef, !exporting);
  const clamped = tall && !expanded && !exporting;
  // A find that lands in the hidden part opens it.
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const reveal = () => setExpanded(true);
    el.addEventListener(REVEAL_EVENT, reveal);
    return () => el.removeEventListener(REVEAL_EVENT, reveal);
  }, []);
  const title = sessionMessageTitle(card, t);
  const sessionPublic = routeId(card.fromSessionId);
  const sessionHref = sessionPublic ? `/sessions/${encodeURIComponent(sessionPublic)}` : null;
  const turnPublic = card.requestTurnId ? routeId(card.requestTurnId) : null;
  const requestHref = sessionPublic
    ? (turnPublic ? sessionRecordHref(sessionPublic, turnPublic) : sessionHref)
    : null;
  return (
    <div ref={rootRef} className="src" data-outcome={card.outcome}>
      <div className="src-head">
        <span className="src-mark"><RollbackOutlined /></span>
        <span>{t('sessions.messageReplyFrom')}</span>
        {sessionHref ? <AppLink className="src-from" to={sessionHref}>{title}</AppLink> : <span className="src-from">{title}</span>}
        <span className={`src-outcome src-outcome-${card.outcome.toLowerCase()}`}>
          {t(SESSION_REPLY_OUTCOME_KEY[card.outcome])}
        </span>
      </div>
      <div className="src-asked">
        <span className="src-label">{t('sessions.messageYouAsked')}</span> {card.requestPreview}
      </div>
      {card.replyOption != null && (
        <div className="src-chose">
          <span className="src-label">{t('sessions.messageChose')}</span> {card.replyOption}. {card.replyOptionLabel ?? ''}
        </div>
      )}
      {card.replyText && (
        <>
          <div ref={bodyRef} className={`src-body${clamped ? ' is-clamped' : ''}`}>
            <MD breaks>{card.replyText}</MD>
          </div>
          {tall && !exporting && (
            <button type="button" className="smc-more" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? t('common.showLess') : t('sessions.messageShowMore')}
            </button>
          )}
        </>
      )}
      {card.outcome === 'UNDELIVERED' && <div className="src-note">{t('sessions.messageNeverSeen')}</div>}
      {card.outcome !== 'REPLIED' && card.excerpt && (
        <div className="src-excerpt">
          <div className="src-label">{t('sessions.messageLastWords')}</div>
          <MD breaks>{card.excerpt}</MD>
        </div>
      )}
      <div className="src-meta">
        {t('sessions.messageHandedBack')}
        {ts ? ` · ${relTime(ts, t)}` : ''}
        {requestHref && (
          <>
            {' · '}
            <AppLink to={requestHref}>{t('sessions.messageOpenRequest')}</AppLink>
          </>
        )}
      </div>
    </div>
  );
}
