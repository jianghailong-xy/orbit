import { useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GUIDE_FEEDBACK_KINDS, GUIDE_FEEDBACK_REPORT_CHARS, GUIDE_FEEDBACK_TITLE_CHARS, type FeedbackUnreadList, type GuideFeedbackCard } from '@orbit/shared';
import { feedbackUnreadQuery, helpAskQuery, readFeedbackUpdates, sendGuideFeedback } from '../../lib/help/helpAsk';
import { useLocale } from '../../lib/locale';
import { AttachmentImage } from '../Transcript';
import { CloseOutlined } from '@ant-design/icons';
import { FEEDBACK_STATUS_KEY, FeedbackReport, FeedbackStatus } from './FeedbackParts';

// The guide's Send feedback card in its panel (docs/mocks/guide-in-ask boards 08 and 09; docs/guide-in-ask-design.md §4.9): a
// bug report or a feature request the guide filled in from the conversation. The person reads it, who gets it and what
// goes with it, and confirms; Edit opens the words for a change. Nothing is sent before they confirm. What the
// admins and their agents tell them afterwards is on the same card (boards 11 and 12).

/**
 * What the person has done to a card they have not sent yet, by card. The panel unmounts its conversation when it is
 * closed or shows another one, and their edits must still be there when they come back.
 */
interface Edits { feedback: GuideFeedbackCard['feedback']; title: string; report: string; includePage: boolean; leftOut: string[]; editing: boolean; closed: boolean; opened: boolean }
const kept = new Map<string, Edits>();

/** The card the panel was asked to show (`showGuideFeedback`), until it has. */
let wanted: string | null = null;
const SHOW = 'guide-feedback-show';

/** Brings a report's card into view: now, or once its conversation is drawn. */
export function showGuideFeedback(feedbackId: string) {
  wanted = feedbackId;
  window.dispatchEvent(new Event(SHOW));
}

/** Tall enough for the whole draft, up to a height that still leaves the buttons in view. */
const rowsFor = (report: string) => Math.min(16, Math.max(4, report.split('\n').length + 1));

export function GuideFeedbackView({ askId, card, pageLabel, superseded }: {
  askId: string;
  card: GuideFeedbackCard;
  pageLabel: string | null;
  /** The conversation has a later card: while unsent, this one folds to a line, so that one problem is not sent twice. */
  superseded: boolean;
}) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Edits>(() => kept.get(card.id) ?? { feedback: card.feedback, title: card.title, report: card.report, includePage: true, leftOut: [], editing: false, closed: false, opened: false });
  const edit = (change: Partial<Edits>) => {
    const next = { ...draft, ...change };
    kept.set(card.id, next);
    setDraft(next);
  };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [allUpdates, setAllUpdates] = useState(false);
  const kindName = (kind: GuideFeedbackCard['feedback']) => t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest');
  /** The time, with the day unless it is today. */
  const time = (at: string | null) => {
    if (!at) return '';
    const day = new Date(at).toDateString() === new Date().toDateString() ? {} : { month: 'short', day: 'numeric' } as const;
    return new Date(at).toLocaleString(resolved, { ...day, hour: '2-digit', minute: '2-digit' });
  };
  const el = useUpdatesRead(askId, card);
  // Which updates were unread when the card was drawn: their dots stay while the person reads.
  const fresh = useRef(new Set<string>());
  if (card.state === 'sent') {
    for (const update of card.updates) if (!update.read) fresh.current.add(update.id);
    const newest = [...card.updates].reverse();
    // An unread one is never folded: a card on screen counts as read.
    const visible = allUpdates ? newest : newest.filter((update, i) => i === 0 || fresh.current.has(update.id));
    const earlier = newest.length - visible.length;
    return (
      <div ref={el} className="guide-card guide-feedback" data-guide-feedback="sent">
        <div className="guide-feedback-top">
          <div className="guide-feedback-name">
            <span className="guide-feedback-kind">{t(card.feedback === 'bug' ? 'common.feedbackYourBug' : 'common.feedbackYourRequest')}</span>
            {card.title}
          </div>
          {card.status === 'new' ? <span className="feedback-status" data-status="sent">{t('common.feedbackSent')}</span> : card.status && <FeedbackStatus status={card.status} />}
        </div>
        {visible.length > 0 && (
          <div className="guide-feedback-updates">
            {visible.map((update, i) => {
              const marked = update.status && t('common.feedbackMarked', { status: t(FEEDBACK_STATUS_KEY[update.status]) });
              return (
                <div key={update.id} className="guide-feedback-update" data-fresh={fresh.current.has(update.id) || undefined}>
                  {fresh.current.has(update.id) && <span className="guide-feedback-dot" role="img" aria-label={t('common.feedbackNew')} />}
                  {update.note ?? marked}
                  <span className="guide-card-note">
                    {[time(update.at), update.note && marked].filter(Boolean).join(' · ')}
                    {earlier > 0 && i === visible.length - 1 && (
                      <>
                        {' · '}
                        <button type="button" className="guide-card-link" onClick={() => setAllUpdates(true)}>{t('common.feedbackEarlier', { count: earlier })}</button>
                      </>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <div className="guide-feedback-when">
          <span>{t('common.feedbackSentAt', { time: time(card.sentAt) })}</span>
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
  if (superseded && !draft.opened) {
    return (
      <div className="guide-feedback-earlier" data-guide-feedback="earlier">
        <span>{t('common.feedbackEarlierDraft')}</span>
        <button type="button" className="guide-card-link" onClick={() => edit({ opened: true })}>{t('common.feedbackEarlierShow')}</button>
      </div>
    );
  }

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

/** Marks the card's updates read once the card is on screen, and brings the card there when the panel was asked for it. */
function useUpdatesRead(askId: string, card: GuideFeedbackCard) {
  const qc = useQueryClient();
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const show = () => {
      if (wanted !== card.id || !el.current) return;
      wanted = null;
      // After the conversation has scrolled to its end, which it does as it opens.
      requestAnimationFrame(() => { void el.current?.scrollIntoView?.({ block: 'center' }); });
    };
    show();
    window.addEventListener(SHOW, show);
    return () => window.removeEventListener(SHOW, show);
  }, [card.id]);
  const lastUnread = card.updates.filter((update) => !update.read).at(-1)?.id;
  useEffect(() => {
    if (!lastUnread || !el.current) return;
    const read = async () => {
      // An administrator viewing as this person only reads: theirs stays unread.
      if (!(await readFeedbackUpdates(askId, card.id, lastUnread).then(() => true, () => false))) return;
      qc.setQueryData<FeedbackUnreadList>(feedbackUnreadQuery().queryKey, (list) => list && { reports: list.reports.filter((report) => report.feedbackId !== card.id) });
      void qc.invalidateQueries({ queryKey: feedbackUnreadQuery().queryKey });
      void qc.invalidateQueries({ queryKey: helpAskQuery(askId).queryKey });
    };
    if (typeof IntersectionObserver === 'undefined') {
      void read();
      return;
    }
    const observer = new IntersectionObserver((entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      void read();
    });
    // The oldest unread one stands below the others.
    observer.observe([...el.current.querySelectorAll('[data-fresh]')].at(-1) ?? el.current);
    return () => observer.disconnect();
  }, [askId, card.id, lastUnread, qc]);
  return el;
}
