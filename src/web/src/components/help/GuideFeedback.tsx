import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { GUIDE_FEEDBACK_KINDS, GUIDE_FEEDBACK_REPORT_CHARS, GUIDE_FEEDBACK_TITLE_CHARS, type GuideFeedbackCard } from '@orbit/shared';
import { helpAskQuery, sendGuideFeedback } from '../../lib/help/helpAsk';
import { useLocale } from '../../lib/locale';
import { SameOriginLink } from '../SameOriginLink';

// The guide's Send feedback card in its panel (docs/mocks/guide-in-ask board 08; docs/guide-in-ask-design.md §4.9): a
// bug report or a feature request the guide filled in from the conversation. The person reads it, who gets it and what
// goes with it, and confirms; Edit opens the words for a change. Nothing is sent before they confirm.

/**
 * What the person has done to a card they have not sent yet, by card. The panel unmounts its conversation when it is
 * closed or shows another one, and their edits must still be there when they come back.
 */
interface Edits { feedback: GuideFeedbackCard['feedback']; title: string; report: string; includePage: boolean; editing: boolean; closed: boolean }
const kept = new Map<string, Edits>();

/** The headings the server writes in a report (help-ask-feedback.ts `draftReport`), drawn bold where they stand. */
const HEADINGS = [
  'server.feedbackDid', 'server.feedbackHappened', 'server.feedbackExpected', 'server.feedbackWhere', 'server.feedbackOften',
  'server.feedbackDifficulty', 'server.feedbackWish',
] as const;

/** Tall enough for the whole draft, up to a height that still leaves the buttons in view. */
const rowsFor = (report: string) => Math.min(16, Math.max(4, report.split('\n').length + 1));

export function GuideFeedbackView({ askId, card, pageLabel }: { askId: string; card: GuideFeedbackCard; pageLabel: string | null }) {
  const { t, resolved } = useLocale();
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Edits>(() => kept.get(card.id) ?? { feedback: card.feedback, title: card.title, report: card.report, includePage: true, editing: false, closed: false });
  const edit = (change: Partial<Edits>) => {
    const next = { ...draft, ...change };
    kept.set(card.id, next);
    setDraft(next);
  };
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const kindName = (kind: GuideFeedbackCard['feedback']) => t(kind === 'bug' ? 'common.feedbackBug' : 'common.feedbackRequest');

  if (card.state === 'sent') {
    return (
      <div className="guide-card guide-feedback" data-guide-feedback="sent">
        <div className="guide-card-head guide-feedback-sent">
          {card.to?.self ? t('common.feedbackSentSelf') : t('common.feedbackSentTo', { name: card.to?.name ?? '' })}
        </div>
        <div className="guide-card-title">{t('common.feedbackSentLine', { kind: kindName(card.feedback), title: card.title })}</div>
        <div className="guide-card-note">
          {t('common.feedbackSentAt', { time: card.sentAt ? new Date(card.sentAt).toLocaleTimeString(resolved, { hour: '2-digit', minute: '2-digit' }) : '' })}
          {' · '}
          <button type="button" className="guide-card-link" aria-expanded={shown} onClick={() => setShown(!shown)}>
            {t(shown ? 'common.feedbackHideSent' : 'common.feedbackShowSent')}
          </button>
          {/* The task is in the admin's own account, which this Ask may not have been made in. */}
          {card.taskId && <>{' · '}<SameOriginLink className="guide-card-link" href={`/tasks/${encodeURIComponent(card.taskId)}`}>{t('common.feedbackOpenTask')}</SameOriginLink></>}
        </div>
        {shown && <pre className="guide-check-lines">{card.report}</pre>}
      </div>
    );
  }
  if (draft.closed) return null;

  // Once the server kept the report, trying again sends those words: they are shown, and no longer edited.
  const saved = card.state === 'saved';
  const words = saved ? card : draft;
  const editing = draft.editing && !saved;
  const empty = !words.title.trim() || !words.report.trim();
  const headings = new Set<string>(HEADINGS.map((key) => t(key)));
  const send = async () => {
    if (sending) return;
    setSending(true);
    setError(null);
    const key = helpAskQuery(askId).queryKey;
    try {
      qc.setQueryData(key, await sendGuideFeedback(askId, card.id, { feedback: words.feedback, title: words.title, report: words.report, includePage: draft.includePage && !!pageLabel }));
      kept.delete(card.id);
    } catch (e) {
      setError((e as Error).message || t('common.feedbackSendError'));
      // The report may have been kept before this failed; the card then says so.
      await qc.invalidateQueries({ queryKey: key });
    } finally {
      setSending(false);
    }
  };
  const problem = saved && !sending ? t('common.feedbackSaved') : error;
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
              <button key={kind} type="button" aria-pressed={words.feedback === kind} disabled={sending} onClick={() => edit({ feedback: kind })}>
                {kindName(kind)}
              </button>
            ))}
          </div>
          <input
            className="guide-feedback-field"
            aria-label={t('common.feedbackTitleAria')}
            value={words.title}
            maxLength={GUIDE_FEEDBACK_TITLE_CHARS}
            readOnly={sending}
            onChange={(e) => edit({ title: e.target.value })}
          />
          <textarea
            className="guide-feedback-field"
            aria-label={t('common.feedbackReportAria')}
            value={words.report}
            rows={rowsFor(words.report)}
            maxLength={GUIDE_FEEDBACK_REPORT_CHARS}
            readOnly={sending}
            onChange={(e) => edit({ report: e.target.value })}
          />
        </>
      ) : (
        <>
          <div className="guide-feedback-to">{t('common.feedbackSentLine', { kind: kindName(words.feedback), title: words.title })}</div>
          <div className="guide-feedback-report">
            {words.report.split('\n').map((line, i) => (headings.has(line) ? <b key={i}>{line}</b> : <span key={i}>{line}</span>))}
          </div>
        </>
      )}
      <div className="guide-feedback-sends">
        <span className="guide-feedback-to">
          {!card.to ? t('common.feedbackNoAdmin') : card.to.self ? t('common.feedbackGoesToSelf') : t('common.feedbackGoesTo', { name: card.to.name })}
        </span>
        <span className="guide-card-note">{t('common.feedbackSendsYou')}</span>
        {pageLabel && !saved && (
          <label className="guide-card-note">
            <input type="checkbox" checked={draft.includePage} disabled={sending} onChange={(e) => edit({ includePage: e.target.checked })} />
            {t('common.feedbackSendsPage', { page: pageLabel })}
          </label>
        )}
        <span className="guide-card-note">{t('common.feedbackSendsOnly')}</span>
      </div>
      {problem && <div className="guide-feedback-error" role="alert">{problem}</div>}
      <div className="guide-card-foot">
        <button type="button" className="guide-card-text" disabled={sending} onClick={() => edit({ closed: true })}>{t('common.dismiss')}</button>
        {!saved && (
          <button type="button" className="guide-card-text" disabled={sending || (editing && empty)} onClick={() => edit({ editing: !editing })}>{t(editing ? 'common.done' : 'common.edit')}</button>
        )}
        <button
          type="button"
          className="guide-card-primary"
          disabled={sending || !card.to || empty}
          onClick={() => void send()}
        >
          {t(problem ? 'common.feedbackTryAgain' : 'common.feedbackSend')}
        </button>
      </div>
    </div>
  );
}
