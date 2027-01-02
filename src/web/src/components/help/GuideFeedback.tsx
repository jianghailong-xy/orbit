import { Fragment, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GUIDE_FEEDBACK_KINDS, GUIDE_FEEDBACK_REPORT_CHARS, GUIDE_FEEDBACK_TITLE_CHARS, USER_FEEDBACK_NOTE_CHARS, type FeedbackUnreadList, type GuideFeedbackCard } from '@orbit/shared';
import { feedbackUnreadQuery, helpAskQuery, readFeedbackUpdates, replyToFeedback, sendGuideFeedback } from '../../lib/help/helpAsk';
import { useMayWork } from '../../lib/accounts';
import { useLocale } from '../../lib/locale';
import { AttachmentImage } from '../Transcript';
import { clockTime } from './clockTime';
import { CloseOutlined } from '@ant-design/icons';
import { FeedbackEvent, FeedbackReport, FeedbackSaid, FeedbackStatus } from './FeedbackParts';

// The guide's Send feedback card in its panel (docs/mocks/guide-in-ask boards 08 and 09; docs/guide-in-ask-design.md §4.9): a
// bug report or a feature request the guide filled in from the conversation. The person reads it, who gets it and what
// goes with it, and confirms; Edit opens the words for a change. Nothing is sent before they confirm. What the
// admins and their agents tell them afterwards is on the same card (boards 11 and 12), and they answer there
// (docs/mocks/user-feedback-replies).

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
  const mayWork = useMayWork();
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
    return new Date(at).toLocaleString(resolved, { ...day, ...clockTime(resolved) });
  };
  const el = useUpdatesRead(askId, card);
  // Which updates were unread when the card was drawn: their marks stay while the person reads.
  const fresh = useRef(new Set<string>());
  if (card.state === 'sent') {
    for (const update of card.updates) if (!update.sender && !update.read) fresh.current.add(update.id);
    // Oldest first, from the first unread one, or else the newest: a card on screen counts as read. The other side's
    // words just before it stay with it.
    const unread = card.updates.findIndex((update) => fresh.current.has(update.id));
    const start = unread === -1 ? Math.max(0, card.updates.length - 1) : unread;
    const answers = start > 0 && card.updates[start - 1].sender !== card.updates[start].sender;
    const earlier = allUpdates ? 0 : start - (answers ? 1 : 0);
    return (
      <div ref={el} className="guide-card guide-feedback" data-guide-feedback="sent">
        <div className="guide-feedback-top">
          <div className="guide-feedback-name">
            <span className="guide-feedback-kind">{t(card.feedback === 'bug' ? 'common.feedbackYourBug' : 'common.feedbackYourRequest')}</span>
            {card.title}
          </div>
          {card.status === 'new' ? <span className="feedback-status" data-status="sent">{t('common.feedbackSent')}</span> : card.status && <FeedbackStatus status={card.status} />}
        </div>
        {card.updates.length > 0 && (
          <div className="feedback-thread guide-feedback-thread">
            {earlier > 0 && (
              <button type="button" className="guide-card-link" onClick={() => setAllUpdates(true)}>{t('common.feedbackEarlier', { count: earlier })}</button>
            )}
            {card.updates.slice(earlier).map((update) => {
              const isNew = fresh.current.has(update.id);
              return (
                <Fragment key={update.id}>
                  {update.note !== null && (
                    <FeedbackSaid sender={update.sender} name={t(update.sender ? 'common.feedbackYou' : 'common.feedbackAdmins')} time={time(update.at)} isNew={isNew}>{update.note}</FeedbackSaid>
                  )}
                  {update.status && <FeedbackEvent status={update.status} time={time(update.at)} isNew={isNew && update.note === null} />}
                </Fragment>
              );
            })}
          </div>
        )}
        {card.receivable && mayWork && <ReplyBox askId={askId} feedbackId={card.id} />}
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
  if (!mayWork) {
    return (
      <div className="guide-card guide-feedback" data-guide-feedback="offered">
        <div className="guide-card-head">
          <span>{t('common.feedbackHead')}</span>
          <span className="guide-card-tag">{t('common.feedbackDrafted')}</span>
        </div>
        <div className="guide-feedback-to">{t('common.feedbackSentLine', { kind: kindName(draft.feedback), title: draft.title })}</div>
        <FeedbackReport report={draft.report} />
      </div>
    );
  }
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

/** What the person has written on a report and not sent, by report, kept as `kept` is. */
const replies = new Map<string, string>();

/** Where the person answers on their report: one line until it is used. */
function ReplyBox({ askId, feedbackId }: { askId: string; feedbackId: string }) {
  const { t } = useLocale();
  const qc = useQueryClient();
  const [note, setNote] = useState(() => replies.get(feedbackId) ?? '');
  const [focused, setFocused] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const write = (next: string) => { replies.set(feedbackId, next); setNote(next); };
  const open = focused || note !== '';
  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    try {
      qc.setQueryData(helpAskQuery(askId).queryKey, await replyToFeedback(askId, feedbackId, note));
      write('');
    } catch (e) {
      setError((e as Error).message || t('common.feedbackReplyError'));
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="guide-feedback-reply" data-open={open || undefined}>
      <textarea
        aria-label={t('common.feedbackReplyAria')}
        placeholder={t('common.feedbackReplyPlaceholder')}
        value={note}
        rows={open ? Math.min(8, Math.max(2, note.split('\n').length)) : 1}
        maxLength={USER_FEEDBACK_NOTE_CHARS}
        readOnly={sending}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onChange={(e) => write(e.target.value)}
      />
      {error && <div className="guide-feedback-error" role="alert">{error}</div>}
      {open && (
        <div className="guide-feedback-reply-foot">
          <span>{t('common.feedbackReplyHint')}</span>
          {/* A press must not take the focus first: the box would fold under it. */}
          <button type="button" className="guide-card-primary" disabled={sending || !note.trim()} onMouseDown={(e) => e.preventDefault()} onClick={() => void send()}>{t('common.feedbackReply')}</button>
        </div>
      )}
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
  const lastUnread = card.updates.filter((update) => !update.sender && !update.read).at(-1)?.id;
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
    // The newest unread one stands below the others.
    observer.observe([...el.current.querySelectorAll('[data-fresh]')].at(-1) ?? el.current);
    return () => observer.disconnect();
  }, [askId, card.id, lastUnread, qc]);
  return el;
}
