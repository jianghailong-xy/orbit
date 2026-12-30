import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GUIDE_FEEDBACK_KINDS, GUIDE_FEEDBACK_REPORT_CHARS, GUIDE_FEEDBACK_TITLE_CHARS, type GuideFeedbackCard } from '@orbit/shared';
import { helpAskQuery, sendGuideFeedback } from '../../lib/help/helpAsk';
import { useLocale } from '../../lib/locale';
import { AttachmentImage } from '../Transcript';
import { CloseOutlined } from '@ant-design/icons';
import { FeedbackReport, FeedbackStatus } from './FeedbackParts';

// The guide's Send feedback card in its panel (docs/mocks/guide-in-ask boards 08 and 09; docs/guide-in-ask-design.md §4.9): a
// bug report or a feature request the guide filled in from the conversation. The person reads it, who gets it and what
// goes with it, and confirms; Edit opens the words for a change. Nothing is sent before they confirm. What an admin
// answers (Admin → User feedback) shows on the same card.

/**
 * What the person has done to a card they have not sent yet, by card. The panel unmounts its conversation when it is
 * closed or shows another one, and their edits must still be there when they come back.
 */
interface Edits { feedback: GuideFeedbackCard['feedback']; title: string; report: string; includePage: boolean; leftOut: string[]; editing: boolean; closed: boolean }
const kept = new Map<string, Edits>();

/** Tall enough for the whole draft, up to a height that still leaves the buttons in view. */
const rowsFor = (report: string) => Math.min(16, Math.max(4, report.split('\n').length + 1));

export function GuideFeedbackView({ askId, card, pageLabel }: { askId: string; card: GuideFeedbackCard; pageLabel: string | null }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Edits>(() => kept.get(card.id) ?? { feedback: card.feedback, title: card.title, report: card.report, includePage: true, leftOut: [], editing: false, closed: false });
  const edit = (change: Partial<Edits>) => {
    const next = { ...draft, ...change };
    kept.set(card.id, next);
    setDraft(next);
  };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const kindName = (kind: GuideFeedbackCard['feedback']) => t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest');
  /** The time, with the day unless it is today. */
  const time = (at: string | null) => {
    if (!at) return '';
    const day = new Date(at).toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' } as const;
    return new Date(at).toLocaleString(resolved, { ...day, hour: '2-digit', minute: '2-digit' });
  };
  if (card.state === 'sent') {
    const answer = card.answer && (card.answer.status !== 'new' || card.answer.note) ? card.answer : null;
    return (
      <div className="guide-card guide-feedback" data-guide-feedback="sent">
        {answer ? (
          <div className="guide-card-head"><span>{t('common.feedbackYours')}</span><FeedbackStatus status={answer.status} /></div>
        ) : (
          <div className="guide-card-head guide-feedback-sent">{t('common.feedbackSent')}</div>
        )}
        <div className="guide-card-title">{t('common.feedbackSentLine', { kind: kindName(card.feedback), title: card.title })}</div>
        {answer?.note && (
          <div className="guide-card-title guide-card-quote">
            {answer.note}
            {answer.by && <span className="guide-card-note">{answer.by} · {time(answer.at)}</span>}
          </div>
        )}
        <div className="guide-card-note">
          {t('common.feedbackSentAt', { time: time(card.sentAt) })}
          {' · '}
          <button type="button" className="guide-card-link" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {t(shown ? 'common.feedbackHideSent' : 'common.feedbackShowSent')}
          </button>
        </div>
        {shown && <pre className="guide-check-lines">{card.report}</pre>}
        {shown && card.attachmentIds.length > 0 && (
          <div className="help-ask-images">{card.attachmentIds.map((id) => <AttachmentImage key={id} id={id} variant="chip" />)}</div>
        )}
      </div>
    );
  }
  if (draft.closed) return null;

  const { editing } = draft;
  const empty = !draft.title.trim() || !draft.report.trim();
  const images = card.attachmentIds.filter((id) => !draft.leftOut.includes(id));
  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    const key = helpAskQuery(askId).queryKey;
    try {
      qc.setQueryData(key, await sendGuideFeedback(askId, card.id, { feedback: draft.feedback, title: draft.title, report: draft.report, includePage: draft.includePage && !!pageLabel, ...(images.length > 0 ? { attachmentIds: images } : {}) }));
      kept.delete(card.id);
    } catch (e) {
      setError((e as Error).message || t('common.feedbackSendError'));
      // It may have been kept all the same; the card then says so.
      await qc.invalidateQueries({ queryKey: key });
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="guide-card guide-feedback" data-guide-feedback={card.state}>
      <div className="guide-card-head">
        <span>{t('common.feedbackHead')}</span>
        <span className="guide-card-tag">{t('common.feedbackDrafted')}</span>
      </div>
      {editing ? (
        <>
          <div className="guide-feedback-kinds" role="group" aria-label={t('common.feedbackKindAria')}>
            {GUIDE_FEEDBACK_KINDS.map((kind) => (
              <button key={kind} type="button" aria-pressed={draft.feedback === kind} disabled={sending} onClick={() => edit({ feedback: kind })}>
                {kindName(kind)}
              </button>
            ))}
          </div>
          <input
            className="guide-feedback-field"
            aria-label={t('common.feedbackTitleAria')}
            value={draft.title}
            maxLength={GUIDE_FEEDBACK_TITLE_CHARS}
            readOnly={sending}
            onChange={(e) => edit({ title: e.target.value })}
          />
          <textarea
            className="guide-feedback-field"
            aria-label={t('common.feedbackReportAria')}
            value={draft.report}
            rows={rowsFor(draft.report)}
            maxLength={GUIDE_FEEDBACK_REPORT_CHARS}
            readOnly={sending}
            onChange={(e) => edit({ report: e.target.value })}
          />
        </>
      ) : (
        <>
          <div className="guide-feedback-to">{t('common.feedbackSentLine', { kind: kindName(draft.feedback), title: draft.title })}</div>
          <FeedbackReport report={draft.report} />
        </>
      )}
      {images.length > 0 && (
        <div className="help-ask-images">
          {images.map((id) => (
            <span key={id} className="composer-pill composer-attach">
              <AttachmentImage id={id} variant="chip" />
              <button type="button" className="composer-attach-remove" aria-label={t('common.feedbackRemoveImage')} disabled={sending} onClick={() => edit({ leftOut: [...draft.leftOut, id] })}>
                <CloseOutlined />
              </button>
            </span>
          ))}
        </div>
      )}
      <div className="guide-feedback-sends">
        <span className="guide-feedback-to">
          {t(card.receivable ? 'common.feedbackGoesToAdmins' : 'common.feedbackNoAdmin')}
        </span>
        <span className="guide-card-note">{t('common.feedbackSendsYou')}</span>
        {pageLabel && (
          <label className="guide-card-note">
            <input type="checkbox" checked={draft.includePage} disabled={sending} onChange={(e) => edit({ includePage: e.target.checked })} />
            {t('common.feedbackSendsPage', { page: pageLabel })}
          </label>
        )}
        <span className="guide-card-note">{t(images.length > 0 ? 'common.feedbackSendsOnlyImages' : 'common.feedbackSendsOnly')}</span>
      </div>
      {error && <div className="guide-feedback-error" role="alert">{error}</div>}
      <div className="guide-card-foot">
        <button type="button" className="guide-card-text" disabled={sending} onClick={() => edit({ closed: true })}>{t('common.dismiss')}</button>
        <button type="button" className="guide-card-text" disabled={sending || (editing && empty)} onClick={() => edit({ editing: !editing })}>{t(editing ? 'common.done' : 'common.edit')}</button>
        <button
          type="button"
          className="guide-card-primary"
          disabled={sending || !card.receivable || empty}
          onClick={() => void send()}
        >
          {t(error ? 'common.feedbackTryAgain' : 'common.feedbackSend')}
        </button>
      </div>
    </div>
  );
}
