import type { ReactNode } from 'react';
import type { UserFeedbackStatus } from '@orbit/shared';
import { englishTranslator, useLocale } from '../../lib/locale';
import './FeedbackParts.css';

// What the sender's card (GuideFeedback.tsx) and Admin → User feedback (pages/AdminUserFeedbackPage.tsx) both draw.

export const FEEDBACK_STATUS_KEY = {
  new: 'common.feedbackStatusNew',
  planned: 'common.feedbackStatusPlanned',
  resolved: 'common.feedbackStatusResolved',
  declined: 'common.feedbackStatusDeclined',
} as const satisfies Record<UserFeedbackStatus, string>;

export function FeedbackStatus({ status }: { status: UserFeedbackStatus }) {
  const { t } = useLocale();
  return <span className="feedback-status" data-status={status}>{t(FEEDBACK_STATUS_KEY[status])}</span>;
}

/** One message of a report's discussion (docs/mocks/user-feedback-replies): who and when over the words, the sender's in blue. */
export function FeedbackSaid({ sender, mark, name, tag, time, from, isNew, action, children }: {
  sender: boolean;
  mark?: ReactNode;
  name: string | null;
  tag?: string;
  time: string;
  from?: ReactNode;
  isNew?: boolean;
  action?: ReactNode;
  children: string;
}) {
  return (
    <div className="feedback-said" data-sender={sender || undefined} data-fresh={isNew || undefined}>
      <div className="feedback-said-head">
        {mark}
        {name && <b>{name}</b>}
        {tag && <span className="feedback-said-tag">{tag}</span>}
        <span>{time}</span>
        {from}
        {isNew && <FeedbackNew />}
        {action}
      </div>
      <div className="feedback-said-words">{children}</div>
    </div>
  );
}

/** A change of status in the discussion: one line of it. */
export function FeedbackEvent({ status, name, time, isNew, action }: { status: UserFeedbackStatus; name?: string | null; time: string; isNew?: boolean; action?: ReactNode }) {
  const { t } = useLocale();
  return (
    <div className="feedback-event" data-status={status} data-fresh={isNew || undefined}>
      {name && <b>{name}</b>}
      <span>{t('common.feedbackMarkedAs')}</span>
      <FeedbackStatus status={status} />
      <span>{time}</span>
      {isNew && <FeedbackNew />}
      {action}
    </div>
  );
}

function FeedbackNew() {
  const { t } = useLocale();
  return <span className="feedback-new">{t('common.feedbackNew')}</span>;
}

/** The headings the server writes in a report (help-ask-feedback.ts `draftReport`), drawn bold where they stand. */
const HEADINGS = [
  'server.feedbackDid', 'server.feedbackHappened', 'server.feedbackExpected', 'server.feedbackWhere', 'server.feedbackOften',
  'server.feedbackDifficulty', 'server.feedbackWish',
] as const;

/** A report as plain text: nothing in it is a link or a picture. */
export function FeedbackReport({ report }: { report: string }) {
  const { t } = useLocale();
  // The sender's language may be another one than the reader's.
  const headings = new Set<string>(HEADINGS.flatMap((key) => [t(key), englishTranslator.t(key)]));
  return (
    <div className="guide-feedback-report">
      {report.split('\n').map((line, i) => (headings.has(line) ? <b key={i}>{line}</b> : <span key={i}>{line}</span>))}
    </div>
  );
}
