import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { USER_FEEDBACK_NOTE_CHARS, type GuideReplyCard, type GuideReplyReport } from '@orbit/shared';
import { helpAskQuery, sendGuideReply } from '../../lib/help/helpAsk';
import { useMayWork } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { useGuide } from '../../lib/guide';
import { clockTime } from './clockTime';
import { FEEDBACK_STATUS_KEY } from './FeedbackParts';
import { showGuideFeedback } from './GuideFeedback';

// A reply to a report that the assistant drafted from the conversation (docs/mocks/user-feedback-replies). The person
// reads it and which report it goes to, picks that where it was not clear, and confirms; nothing is sent before.

/** What the person has done to a draft they have not sent, by card: the panel unmounts its conversation when it is closed. */
interface Edits { note: string; picked: GuideReplyReport | null; editing: boolean; closed: boolean; opened: boolean }
const kept = new Map<string, Edits>();

export function GuideReplyView({ askId, card, superseded }: {
  askId: string;
  card: GuideReplyCard;
  /** The conversation has a later draft: while unsent, this one folds to a line, so that one thing is not said twice. */
  superseded: boolean;
}) {
  const { t, resolved } = useLocale();
  const mayWork = useMayWork();
  const qc = useQueryClient();
  const guide = useGuide();
  const [draft, setDraft] = useState<Edits>(() => kept.get(card.id) ?? { note: card.note, picked: null, editing: false, closed: false, opened: false });
  const edit = (change: Partial<Edits>) => {
    const next = { ...draft, ...change };
    kept.set(card.id, next);
    setDraft(next);
  };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const report = card.report ?? draft.picked;

  if (card.state === 'sent' && report) {
    return (
      <div className="guide-card guide-feedback" data-guide-reply="sent">
        <div className="guide-card-head">
          <span className="guide-reply-sent">✓ {t('common.feedbackReplySent')}</span>
          <span className="guide-card-tag">{card.sentAt && new Date(card.sentAt).toLocaleTimeString(resolved, clockTime(resolved))}</span>
        </div>
        <span className="guide-card-note">{t('common.feedbackReplyAbout', { title: report.title })}</span>
        <div className="guide-reply-note">{card.note}</div>
        <div className="guide-card-foot">
          <button
            type="button"
            className="guide-card-link"
            onClick={() => {
              if (report.askId !== askId) {
                if (!guide.open) guide.openGuide();
                guide.setGuideSession(report.askId);
              }
              showGuideFeedback(report.feedbackId);
            }}
          >
            {t('common.feedbackReplyOpen')}
          </button>
        </div>
      </div>
    );
  }
  if (draft.closed) return null;
  if (superseded && !draft.opened) {
    return (
      <div className="guide-feedback-earlier" data-guide-reply="earlier">
        <span>{t('common.feedbackEarlierDraft')}</span>
        <button type="button" className="guide-card-link" onClick={() => edit({ opened: true })}>{t('common.feedbackEarlierShow')}</button>
      </div>
    );
  }
  if (!mayWork) {
    return (
      <div className="guide-card guide-feedback" data-guide-reply="offered">
        <div className="guide-card-head">
          <span>{t('common.feedbackReplyHead')}</span>
          <span className="guide-card-tag">{t('common.feedbackDrafted')}</span>
        </div>
        {report && <span className="guide-card-note">{t('common.feedbackReplyAbout', { title: report.title })}</span>}
        <div className="guide-reply-note">{draft.note}</div>
      </div>
    );
  }
  if (!report) {
    return (
      <div className="guide-reply-choices" data-guide-reply="choose" role="group" aria-label={t('common.feedbackReplyWhich')}>
        <span>{t('common.feedbackReplyWhich')}</span>
        {card.choices.map((choice) => (
          <button key={choice.feedbackId} type="button" onClick={() => edit({ picked: choice })}>
            {choice.title}
            <small>{t(FEEDBACK_STATUS_KEY[choice.status])}</small>
          </button>
        ))}
      </div>
    );
  }
  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    const key = helpAskQuery(askId).queryKey;
    try {
      qc.setQueryData(key, await sendGuideReply(askId, card.id, { note: draft.note, feedbackId: report.feedbackId }));
      kept.delete(card.id);
      if (report.askId !== askId) void qc.invalidateQueries({ queryKey: helpAskQuery(report.askId).queryKey });
    } catch (e) {
      setError((e as Error).message || t('common.feedbackReplyError'));
      // It may have been kept all the same; the card then says so.
      await qc.invalidateQueries({ queryKey: key });
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="guide-card guide-feedback" data-guide-reply="offered">
      <div className="guide-card-head">
        <span>{t('common.feedbackReplyHead')}</span>
        <span className="guide-card-tag">{t('common.feedbackDrafted')}</span>
      </div>
      <span className="guide-card-note">{t('common.feedbackReplyAbout', { title: report.title })}</span>
      {draft.editing ? (
        <textarea
          className="guide-feedback-field"
          aria-label={t('common.feedbackReplyAria')}
          value={draft.note}
          rows={4}
          maxLength={USER_FEEDBACK_NOTE_CHARS}
          readOnly={sending}
          onChange={(e) => edit({ note: e.target.value })}
        />
      ) : <div className="guide-reply-note">{draft.note}</div>}
      {error && <div className="guide-feedback-error" role="alert">{error}</div>}
      <div className="guide-card-foot">
        <button type="button" className="guide-card-text" disabled={sending} onClick={() => edit({ closed: true })}>{t('common.feedbackReplyDiscard')}</button>
        <button type="button" className="guide-card-text" disabled={sending || (draft.editing && !draft.note.trim())} onClick={() => edit({ editing: !draft.editing })}>{t(draft.editing ? 'common.done' : 'common.edit')}</button>
        <button type="button" className="guide-card-primary" disabled={sending || !draft.note.trim()} onClick={() => void send()}>{t(error ? 'common.feedbackTryAgain' : 'common.feedbackSend')}</button>
      </div>
    </div>
  );
}
